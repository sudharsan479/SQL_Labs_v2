import type {
  DatabaseWorkspaceMeta,
  QueryExecutionResult,
  QueryStatementResult,
  SqlCellValue,
  SqlEngineAdapter,
  TableSummary,
} from './types';

export interface WorkspaceCommandCallbacks {
  getDatabases: () => DatabaseWorkspaceMeta[];
  getActiveDatabaseId: () => string;
  createDatabaseByName: (name: string, ifNotExists: boolean) => Promise<DatabaseWorkspaceMeta>;
  switchDatabaseByNameOrId: (nameOrId: string) => Promise<DatabaseWorkspaceMeta>;
  dropDatabaseByName: (name: string, ifExists: boolean) => Promise<void>;
}

export interface SqlStatementSpan {
  sql: string;
  startOffset: number;
  endOffset: number;
}

interface ProcParam {
  name: string;
  mode: 'IN' | 'OUT' | 'INOUT';
  defaultExpr?: string;
}

interface StoredProcedureDef {
  name: string;
  key: string;
  params: ProcParam[];
  body: string;
  createdAt: string;
}

const sessionVarsByAdapter = new WeakMap<SqlEngineAdapter, Map<string, SqlCellValue>>();
const storedProcsByAdapter = new WeakMap<SqlEngineAdapter, Map<string, StoredProcedureDef>>();

function getSessionVars(adapter: SqlEngineAdapter): Map<string, SqlCellValue> {
  let map = sessionVarsByAdapter.get(adapter);
  if (!map) {
    map = new Map<string, SqlCellValue>();
    sessionVarsByAdapter.set(adapter, map);
  }
  return map;
}

function getStoredProcs(adapter: SqlEngineAdapter): Map<string, StoredProcedureDef> {
  let map = storedProcsByAdapter.get(adapter);
  if (!map) {
    map = new Map<string, StoredProcedureDef>();
    storedProcsByAdapter.set(adapter, map);
  }
  return map;
}

function toSqlLiteral(val: SqlCellValue): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (val instanceof Uint8Array) {
    const hex = Array.from(val)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
    return `X'${hex}'`;
  }
  return `'${String(val).replace(/'/g, "''")}'`;
}

function splitTopLevelCommas(str: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let start = 0;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const next = str[i + 1] ?? '';

    if (ch === "'" && !inDouble && !inBacktick) {
      if (inSingle && next === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle && !inBacktick) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === '`' && !inSingle && !inDouble) {
      inBacktick = !inBacktick;
      continue;
    }
    if (inSingle || inDouble || inBacktick) continue;

    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(str.slice(start, i).trim());
      start = i + 1;
    }
  }

  const tail = str.slice(start).trim();
  if (tail.length > 0 || parts.length > 0) {
    parts.push(tail);
  }
  return parts;
}

/**
 * Safely substitutes `@var` session/local variables (and optional bare procedure
 * parameter identifiers) outside string literals, quoted identifiers, and comments.
 */
function substituteVariables(
  sql: string,
  vars: Map<string, SqlCellValue>,
  bareParamNames?: Set<string>,
): string {
  if (vars.size === 0) return sql;

  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1] ?? '';

    if (inLineComment) {
      out += ch;
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      out += ch;
      if (ch === '*' && next === '/') {
        out += '/';
        i++;
        inBlockComment = false;
      }
      continue;
    }

    if (!inSingle && !inDouble && !inBacktick) {
      if (ch === '-' && next === '-') {
        out += '--';
        i++;
        inLineComment = true;
        continue;
      }
      if (ch === '/' && next === '*') {
        out += '/*';
        i++;
        inBlockComment = true;
        continue;
      }
    }

    if (ch === "'" && !inDouble && !inBacktick) {
      out += ch;
      if (inSingle && next === "'") {
        out += "'";
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle && !inBacktick) {
      out += ch;
      inDouble = !inDouble;
      continue;
    }
    if (ch === '`' && !inSingle && !inDouble) {
      out += ch;
      inBacktick = !inBacktick;
      continue;
    }

    if (!inSingle && !inDouble && !inBacktick) {
      // @var (skip @@ system variables)
      if (ch === '@' && next !== '@' && (i === 0 || sql[i - 1] !== '@')) {
        const m = /^@([a-zA-Z_][a-zA-Z0-9_]*)/.exec(sql.slice(i));
        if (m) {
          const key = m[1].toLowerCase();
          if (vars.has(key)) {
            out += toSqlLiteral(vars.get(key) ?? null);
            i += m[0].length - 1;
            continue;
          }
        }
      }

      // Bare procedure parameter names (e.g. min_sal inside MySQL CREATE PROCEDURE)
      if (
        bareParamNames &&
        bareParamNames.size > 0 &&
        /[a-zA-Z_]/.test(ch) &&
        (i === 0 || !/[a-zA-Z0-9_.]/.test(sql[i - 1]))
      ) {
        const m = /^([a-zA-Z_][a-zA-Z0-9_]*)/.exec(sql.slice(i));
        if (m) {
          const afterIdx = i + m[0].length;
          const afterRest = sql.slice(afterIdx).trimStart();
          const key = m[1].toLowerCase();
          // Don't substitute function calls foo(...) or qualified rhs like tbl.col
          if (bareParamNames.has(key) && vars.has(key) && !afterRest.startsWith('(')) {
            out += toSqlLiteral(vars.get(key) ?? null);
            i += m[0].length - 1;
            continue;
          }
          out += m[0];
          i += m[0].length - 1;
          continue;
        }
      }
    }

    out += ch;
  }

  return out;
}

/**
 * Splits a SQL script into top-level semicolon-delimited statement spans while
 * respecting quotes, comments, and BEGIN...END / CASE...END / IF...END IF blocks.
 */
export function splitSqlStatementSpans(sql: string): SqlStatementSpan[] {
  const spans: SqlStatementSpan[] = [];
  let chunkStart = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  const blockStack: ('BEGIN' | 'CASE')[] = [];

  const pushChunk = (rawEnd: number, endWithSemicolon: number) => {
    const raw = sql.slice(chunkStart, rawEnd);
    const trimmed = raw.trim();
    if (trimmed.length === 0) return;
    if (stripLeadingComments(trimmed).length === 0) return;

    const leadWs = raw.length - raw.trimStart().length;
    const trailWs = raw.length - raw.trimEnd().length;
    spans.push({
      sql: trimmed,
      startOffset: chunkStart + leadWs,
      endOffset: Math.max(endWithSemicolon, rawEnd - trailWs),
    });
  };

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1] ?? '';

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        i++;
        inBlockComment = false;
      }
      continue;
    }

    if (!inSingle && !inDouble && !inBacktick) {
      if (ch === '-' && next === '-') {
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
    }

    if (ch === "'" && !inDouble && !inBacktick) {
      if (inSingle && next === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }

    if (ch === '"' && !inSingle && !inBacktick) {
      inDouble = !inDouble;
      continue;
    }

    if (ch === '`' && !inSingle && !inDouble) {
      inBacktick = !inBacktick;
      continue;
    }

    if (!inSingle && !inDouble && !inBacktick) {
      const tail = sql.slice(i);
      const isWordStart = i === 0 || !/[a-zA-Z0-9_]/.test(sql[i - 1]);

      if (isWordStart && /^BEGIN\b/i.test(tail)) {
        const afterBegin = tail.slice(5);
        // Only treat compound BEGIN ... END blocks as nested blocks (skip transaction BEGIN; / BEGIN TRANSACTION)
        if (!/^\s*(?:;|TRANSACTION|IMMEDIATE|DEFERRED|EXCLUSIVE|WORK|$)/i.test(afterBegin)) {
          blockStack.push('BEGIN');
        }
      } else if (isWordStart && /^CASE\b/i.test(tail)) {
        blockStack.push('CASE');
      } else if (blockStack.length > 0 && isWordStart && /^END\b/i.test(tail)) {
        if (/^END\s+(?:IF|WHILE|LOOP|REPEAT)\b/i.test(tail)) {
          // Control-flow terminators (END IF, END WHILE, etc.) do not close an enclosing BEGIN
        } else if (/^END\s+CASE\b/i.test(tail)) {
          if (blockStack[blockStack.length - 1] === 'CASE') {
            blockStack.pop();
          }
          // Skip past "END CASE" so CASE is not pushed again
          i += 3;
          while (i < sql.length && !/[cC]/.test(sql[i])) i++;
          i += 3;
          continue;
        } else {
          blockStack.pop();
        }
      }

      if (ch === ';' && blockStack.length === 0) {
        pushChunk(i, i + 1);
        chunkStart = i + 1;
      }
    }
  }

  pushChunk(sql.length, sql.length);
  return spans;
}

/**
 * Returns the single SQL statement at or nearest to the given cursor offset.
 */
export function findSqlStatementAtOffset(
  sql: string,
  offset: number,
): { span: SqlStatementSpan; index: number; total: number } | null {
  const spans = splitSqlStatementSpans(sql);
  if (spans.length === 0) return null;
  if (spans.length === 1) return { span: spans[0], index: 0, total: 1 };

  for (let i = 0; i < spans.length; i++) {
    if (offset >= spans[i].startOffset && offset <= spans[i].endOffset) {
      return { span: spans[i], index: i, total: spans.length };
    }
  }

  for (let i = 0; i < spans.length; i++) {
    if (offset < spans[i].startOffset) {
      return { span: spans[i], index: i, total: spans.length };
    }
  }

  const lastIdx = spans.length - 1;
  return { span: spans[lastIdx], index: lastIdx, total: spans.length };
}

export function splitTopLevelSqlChunks(sql: string): string[] {
  return splitSqlStatementSpans(sql).map((s) => s.sql);
}

function stripLeadingComments(sql: string): string {
  let i = 0;
  while (i < sql.length) {
    while (i < sql.length && /\s/.test(sql[i])) i++;
    if (sql[i] === '-' && sql[i + 1] === '-') {
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (sql[i] === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    break;
  }
  return sql.slice(i).trim();
}

function unquoteName(raw: string): string {
  return raw.trim().replace(/^[`"[']|[`"'\]]$/g, '');
}

function sqlLikeToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/^['"]|['"]$/g, '')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

function makeMissingTableResult(
  tableName: string,
  clean: string,
  allStatements: QueryStatementResult[],
  startTime: number,
  totalRowsReturned: number,
  totalRowsAffected: number,
  mutatedAnyDb: boolean,
): QueryExecutionResult {
  return {
    status: 'error',
    statements: allStatements,
    durationMs: Number((performance.now() - startTime).toFixed(2)),
    totalRowsReturned,
    totalRowsAffected,
    mutatedDatabase: mutatedAnyDb,
    error: {
      category: 'Missing Table or View',
      message: `Table "${tableName}" does not exist.`,
      rawMessage: `no such table: ${tableName}`,
      query: clean,
      line: 1,
      column: 1,
      hint: 'Check the table name in the Explorer.',
    },
  };
}

function makeSimpleErrorResult(
  message: string,
  hint: string,
  clean: string,
  allStatements: QueryStatementResult[],
  startTime: number,
  totalRowsReturned: number,
  totalRowsAffected: number,
  mutatedAnyDb: boolean,
): QueryExecutionResult {
  return {
    status: 'error',
    statements: allStatements,
    durationMs: Number((performance.now() - startTime).toFixed(2)),
    totalRowsReturned,
    totalRowsAffected,
    mutatedDatabase: mutatedAnyDb,
    error: {
      category: 'Execution Error',
      message,
      rawMessage: message,
      query: clean,
      line: 1,
      column: 1,
      hint,
    },
  };
}

function parseProcedureDefinition(clean: string): StoredProcedureDef | null {
  // MySQL: CREATE [OR REPLACE] PROCEDURE [IF NOT EXISTS] name(params) BEGIN ... END
  const mysqlMatch =
    /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:PROCEDURE|PROC)\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)\s*\(([\s\S]*?)\)\s*(?:DETERMINISTIC|NOT\s+DETERMINISTIC|READS\s+SQL\s+DATA|MODIFIES\s+SQL\s+DATA|NO\s+SQL|SQL\s+SECURITY\s+\w+|COMMENT\s+'[^']*')*\s*BEGIN\s+([\s\S]+?)\s*END\s*;?$/i.exec(
      clean,
    );

  if (mysqlMatch) {
    const rawName = unquoteName(mysqlMatch[1]);
    const rawParams = mysqlMatch[2].trim();
    const params: ProcParam[] = [];
    if (rawParams) {
      for (const p of splitTopLevelCommas(rawParams)) {
        const pm = /^(?:(IN|OUT|INOUT)\s+)?([a-zA-Z_@][a-zA-Z0-9_]*)\s+([\s\S]+)$/i.exec(
          p.trim(),
        );
        if (pm) {
          const mode = (pm[1]?.toUpperCase() as 'IN' | 'OUT' | 'INOUT') || 'IN';
          const name = pm[2].replace(/^@/, '').toLowerCase();
          const defMatch = /\bDEFAULT\s+([\s\S]+)$/i.exec(pm[3]);
          params.push({
            name,
            mode,
            defaultExpr: defMatch?.[1]?.trim(),
          });
        }
      }
    }
    return {
      name: rawName,
      key: rawName.toLowerCase(),
      params,
      body: mysqlMatch[3].trim(),
      createdAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
    };
  }

  // T-SQL: CREATE [OR ALTER] PROCEDURE|PROC name [@p1 TYPE [= def], ...] AS BEGIN ... END
  const tsqlMatch =
    /^CREATE\s+(?:OR\s+ALTER\s+|OR\s+REPLACE\s+)?(?:PROCEDURE|PROC)\s+([^\s(;]+)(?:\s+([\s\S]*?))?\s+\bAS\b\s+(?:BEGIN\s+([\s\S]+?)\s*END|([\s\S]+))\s*;?$/i.exec(
      clean,
    );

  if (tsqlMatch) {
    const rawName = unquoteName(tsqlMatch[1]);
    const rawParams = (tsqlMatch[2] ?? '').replace(/^\(|\)$/g, '').trim();
    const params: ProcParam[] = [];
    if (rawParams) {
      for (const p of splitTopLevelCommas(rawParams)) {
        const pm = /^@([a-zA-Z_][a-zA-Z0-9_]*)\s+[^=]+?(?:\s*=\s*([\s\S]+))?$/i.exec(p.trim());
        if (pm) {
          const isOut = /\bOUT(?:PUT)?\s*$/i.test(p);
          params.push({
            name: pm[1].toLowerCase(),
            mode: isOut ? 'OUT' : 'IN',
            defaultExpr: pm[2]?.replace(/\bOUT(?:PUT)?\s*$/i, '').trim(),
          });
        }
      }
    }
    const body = (tsqlMatch[3] ?? tsqlMatch[4] ?? '').trim();
    return {
      name: rawName,
      key: rawName.toLowerCase(),
      params,
      body,
      createdAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
    };
  }

  return null;
}

/**
 * Splits a procedural body into top-level procedural blocks, keeping
 * IF ... THEN ... END IF and WHILE ... DO ... END WHILE intact.
 */
function splitProceduralStatements(body: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  let ifDepth = 0;
  let whileDepth = 0;
  let beginDepth = 0;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    const next = body[i + 1] ?? '';

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        i++;
        inBlockComment = false;
      }
      continue;
    }
    if (!inSingle && !inDouble && !inBacktick) {
      if (ch === '-' && next === '-') {
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
    }
    if (ch === "'" && !inDouble && !inBacktick) {
      if (inSingle && next === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle && !inBacktick) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === '`' && !inSingle && !inDouble) {
      inBacktick = !inBacktick;
      continue;
    }
    if (inSingle || inDouble || inBacktick) continue;

    const tail = body.slice(i);
    const wordStart = i === 0 || !/[a-zA-Z0-9_]/.test(body[i - 1]);
    if (wordStart) {
      if (/^END\s+IF\b/i.test(tail)) {
        ifDepth = Math.max(0, ifDepth - 1);
      } else if (/^END\s+WHILE\b/i.test(tail)) {
        whileDepth = Math.max(0, whileDepth - 1);
      } else if (/^IF\b/i.test(tail) && !/^IF\s+(?:NOT\s+)?EXISTS\b/i.test(tail)) {
        // Distinguish control-flow `IF <cond> THEN` from expression `IF(a, b, c)`
        if (/^IF\s+[\s\S]*?\bTHEN\b/i.test(tail) && !/^IF\s*\([^)]*,/i.test(tail)) {
          ifDepth++;
        }
      } else if (/^WHILE\b/i.test(tail)) {
        whileDepth++;
      } else if (/^BEGIN\b/i.test(tail)) {
        beginDepth++;
      } else if (/^END\b/i.test(tail)) {
        beginDepth = Math.max(0, beginDepth - 1);
      }
    }

    if (ch === ';' && ifDepth === 0 && whileDepth === 0 && beginDepth === 0) {
      const stmt = body.slice(start, i).trim();
      if (stmt && stripLeadingComments(stmt)) statements.push(stmt);
      start = i + 1;
    }
  }

  const tailStmt = body.slice(start).trim();
  if (tailStmt && stripLeadingComments(tailStmt)) statements.push(tailStmt);
  return statements;
}

interface IfBranch {
  condition: string | null; // null means ELSE
  body: string;
}

function parseIfStatement(stmt: string): IfBranch[] | null {
  const m = /^IF\s+([\s\S]+?)\s+THEN\s+([\s\S]+)\s+END\s+IF\s*;?$/i.exec(stmt.trim());
  if (!m) return null;

  const branches: IfBranch[] = [];
  let currentCond: string | null = m[1].trim();
  const rest = m[2];

  // Scan top-level ELSEIF / ELSE at depth 0
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  let segStart = 0;

  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && rest[i + 1] === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;

    const tail = rest.slice(i);
    const wordStart = i === 0 || !/[a-zA-Z0-9_]/.test(rest[i - 1]);
    if (!wordStart) continue;

    if (/^IF\b/i.test(tail) && !/^IF\s*\(/i.test(tail) && !/^IF\s+(?:NOT\s+)?EXISTS\b/i.test(tail)) {
      depth++;
    } else if (/^END\s+IF\b/i.test(tail)) {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      const elseIfMatch = /^(?:ELSEIF|ELSIF|ELSE\s+IF)\s+([\s\S]+?)\s+THEN\b/i.exec(tail);
      if (elseIfMatch) {
        branches.push({ condition: currentCond, body: rest.slice(segStart, i).trim() });
        currentCond = elseIfMatch[1].trim();
        i += elseIfMatch[0].length - 1;
        segStart = i + 1;
        continue;
      }
      const elseMatch = /^ELSE\b/i.exec(tail);
      if (elseMatch) {
        branches.push({ condition: currentCond, body: rest.slice(segStart, i).trim() });
        currentCond = null;
        i += elseMatch[0].length - 1;
        segStart = i + 1;
      }
    }
  }

  branches.push({ condition: currentCond, body: rest.slice(segStart).trim() });
  return branches;
}

async function evaluateScalarExpr(
  expr: string,
  adapter: SqlEngineAdapter,
  vars: Map<string, SqlCellValue>,
  bareParamNames?: Set<string>,
): Promise<{ ok: true; value: SqlCellValue } | { ok: false; error: QueryExecutionResult }> {
  const resolved = substituteVariables(expr.trim(), vars, bareParamNames);
  const res = await adapter.execute(`SELECT (${resolved})`);
  if (res.status === 'error') {
    return { ok: false, error: res };
  }
  const value = res.statements[0]?.rows[0]?.[0] ?? null;
  return { ok: true, value };
}

export async function runSqlWithWorkspaceCommands(
  sql: string,
  adapter: SqlEngineAdapter,
  callbacks: WorkspaceCommandCallbacks,
  extraContext?: {
    localVars?: Map<string, SqlCellValue>;
    bareParams?: Set<string>;
  },
): Promise<QueryExecutionResult> {
  const chunks = splitTopLevelSqlChunks(sql);
  const startTime = performance.now();
  const sessionVars = getSessionVars(adapter);
  const storedProcs = getStoredProcs(adapter);
  const activeVars = extraContext?.localVars ?? sessionVars;
  const bareParams = extraContext?.bareParams;

  if (chunks.length === 0) {
    return adapter.execute(sql);
  }

  const allStatements: QueryStatementResult[] = [];
  let totalRowsReturned = 0;
  let totalRowsAffected = 0;
  let mutatedAnyDb = false;

  const sqliteBuffer: string[] = [];

  const flushSqliteBuffer = async (): Promise<QueryExecutionResult | null> => {
    if (sqliteBuffer.length === 0) return null;
    const combined = sqliteBuffer.join(';\n') + ';';
    sqliteBuffer.length = 0;
    const res = await adapter.execute(combined);
    allStatements.push(...res.statements);
    totalRowsReturned += res.totalRowsReturned;
    totalRowsAffected += res.totalRowsAffected;
    if (res.mutatedDatabase) mutatedAnyDb = true;
    return res;
  };

  const buildDescribeRows = async (
    tableName: string,
    includeExtra: boolean,
  ): Promise<{ columns: string[]; rows: SqlCellValue[][] } | null> => {
    const cols = await adapter.describeTable(tableName, 'main');
    if (cols.length === 0) return null;
    if (includeExtra) {
      return {
        columns: ['Field', 'Type', 'Null', 'Key', 'Default', 'Extra'],
        rows: cols.map((c) => [
          c.name,
          c.type,
          c.notnull ? 'NO' : 'YES',
          c.primaryKey ? 'PRI' : c.foreignKey ? 'MUL' : '',
          c.defaultValue,
          c.primaryKey && /int/i.test(c.type) ? 'auto_increment' : '',
        ]),
      };
    }
    return {
      columns: ['Field', 'Type', 'Null', 'Key', 'Default'],
      rows: cols.map((c) => [
        c.name,
        c.type,
        c.notnull ? 'NO' : 'YES',
        c.primaryKey ? 'PRI' : c.foreignKey ? 'MUL' : '',
        c.defaultValue,
      ]),
    };
  };

  for (const chunk of chunks) {
    const clean = stripLeadingComments(chunk);
    if (!clean) continue;

    // 0a. Session / local user variables: SET @var = expr, @var2 := expr2
    if (/^SET\s+@/i.test(clean) && !/^SET\s+@@/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const assignBody = clean.replace(/^SET\s+/i, '');
      const pairs = splitTopLevelCommas(assignBody);
      for (const pair of pairs) {
        const assignMatch = /^@([a-zA-Z_][a-zA-Z0-9_]*)\s*:?=\s*([\s\S]+)$/.exec(pair.trim());
        if (!assignMatch) {
          return makeSimpleErrorResult(
            `Invalid SET assignment syntax: ${pair}`,
            'Use SET @variable_name = expression.',
            clean,
            allStatements,
            startTime,
            totalRowsReturned,
            totalRowsAffected,
            mutatedAnyDb,
          );
        }
        const varKey = assignMatch[1].toLowerCase();
        const evalRes = await evaluateScalarExpr(assignMatch[2], adapter, activeVars, bareParams);
        if (!evalRes.ok) {
          return {
            ...evalRes.error,
            statements: allStatements,
            durationMs: Number((performance.now() - startTime).toFixed(2)),
          };
        }
        activeVars.set(varKey, evalRes.value);
        if (activeVars !== sessionVars) {
          sessionVars.set(varKey, evalRes.value);
        }
      }

      allStatements.push({
        statement: clean,
        columns: [],
        rows: [],
        rowsAffected: 0,
        isResultSet: false,
      });
      continue;
    }

    // 0b. T-SQL / Procedure DECLARE @var TYPE [= expr] or MySQL DECLARE var TYPE [DEFAULT expr]
    if (/^DECLARE\s+/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const declBody = clean.replace(/^DECLARE\s+/i, '');
      const items = splitTopLevelCommas(declBody);
      for (const item of items) {
        const dm =
          /^(@?[a-zA-Z_][a-zA-Z0-9_]*)\s+([a-zA-Z_][a-zA-Z0-9_]*(?:\s*\([^)]*\))?)(?:\s*(?:=|DEFAULT)\s*([\s\S]+))?$/i.exec(
            item.trim(),
          );
        if (dm) {
          const varKey = dm[1].replace(/^@/, '').toLowerCase();
          if (dm[3]) {
            const evalRes = await evaluateScalarExpr(dm[3], adapter, activeVars, bareParams);
            if (!evalRes.ok) {
              return {
                ...evalRes.error,
                statements: allStatements,
                durationMs: Number((performance.now() - startTime).toFixed(2)),
              };
            }
            activeVars.set(varKey, evalRes.value);
          } else if (!activeVars.has(varKey)) {
            activeVars.set(varKey, null);
          }
          if (bareParams) bareParams.add(varKey);
        }
      }

      allStatements.push({
        statement: clean,
        columns: [],
        rows: [],
        rowsAffected: 0,
        isResultSet: false,
      });
      continue;
    }

    // 0c. Local variable assignment inside procedure without @: SET local_var = expr
    if (bareParams && /^SET\s+[a-zA-Z_][a-zA-Z0-9_]*\s*:?=/i.test(clean)) {
      const m = /^SET\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*:?=\s*([\s\S]+)$/i.exec(clean);
      if (m && bareParams.has(m[1].toLowerCase())) {
        const flushed = await flushSqliteBuffer();
        if (flushed?.status === 'error') return flushed;
        const evalRes = await evaluateScalarExpr(m[2], adapter, activeVars, bareParams);
        if (!evalRes.ok) return evalRes.error;
        activeVars.set(m[1].toLowerCase(), evalRes.value);
        allStatements.push({
          statement: clean,
          columns: [],
          rows: [],
          rowsAffected: 0,
          isResultSet: false,
        });
        continue;
      }
    }

    // 0d. MySQL / Postgres session SET directives (SET NAMES, SET FOREIGN_KEY_CHECKS, etc.)
    if (
      /^SET\s+(?:NAMES\s+\S+|(?:CHARACTER\s+SET|CHARSET)\s+\S+|(?:GLOBAL|SESSION)\s+\S+\s*=.*|(?:FOREIGN_KEY_CHECKS|SQL_MODE|AUTOCOMMIT|UNIQUE_CHECKS|TIME_ZONE|NAMES|NOCOUNT\s+(?:ON|OFF))\s*(?:=.*)?|@@\S+\s*=.*)\s*$/i.test(
        clean,
      )
    ) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;
      allStatements.push({
        statement: clean,
        columns: [],
        rows: [],
        rowsAffected: 0,
        isResultSet: false,
      });
      continue;
    }

    // 0e. Stored Procedure: CREATE [OR REPLACE] PROCEDURE ...
    if (/^CREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?(?:PROCEDURE|PROC)\b/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const procDef = parseProcedureDefinition(clean);
      if (!procDef) {
        return makeSimpleErrorResult(
          'Could not parse stored procedure definition.',
          'Use CREATE PROCEDURE name(IN param TYPE) BEGIN ... END; or T-SQL CREATE PROCEDURE name @param TYPE AS BEGIN ... END;',
          clean,
          allStatements,
          startTime,
          totalRowsReturned,
          totalRowsAffected,
          mutatedAnyDb,
        );
      }

      storedProcs.set(procDef.key, procDef);
      allStatements.push({
        statement: clean,
        columns: [],
        rows: [],
        rowsAffected: 0,
        isResultSet: false,
      });
      continue;
    }

    // 0f. DROP PROCEDURE [IF EXISTS] name
    const dropProcMatch = /^DROP\s+(?:PROCEDURE|PROC)\s+(IF\s+EXISTS\s+)?([^\s;]+)\s*$/i.exec(clean);
    if (dropProcMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;
      const ifExists = Boolean(dropProcMatch[1]);
      const name = unquoteName(dropProcMatch[2]);
      const key = name.toLowerCase();
      if (!storedProcs.has(key) && !ifExists) {
        return makeSimpleErrorResult(
          `Stored procedure "${name}" does not exist.`,
          'Use DROP PROCEDURE IF EXISTS or check SHOW PROCEDURE STATUS.',
          clean,
          allStatements,
          startTime,
          totalRowsReturned,
          totalRowsAffected,
          mutatedAnyDb,
        );
      }
      storedProcs.delete(key);
      allStatements.push({
        statement: clean,
        columns: [],
        rows: [],
        rowsAffected: 0,
        isResultSet: false,
      });
      continue;
    }

    // 0g. CALL proc(...) or EXEC[UTE] proc [args] (when not sp_help/sp_columns)
    const callMatch =
      /^(?:CALL\s+([^\s(]+)(?:\s*\(([\s\S]*)\))?|EXEC(?:UTE)?\s+(?!sp_(?:help|columns)\b)([^\s(;]+)(?:\s+([\s\S]*))?)\s*$/i.exec(
        clean,
      );
    if (callMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const procRawName = unquoteName(callMatch[1] || callMatch[3]);
      const procDef = storedProcs.get(procRawName.toLowerCase());
      if (!procDef) {
        return makeSimpleErrorResult(
          `Stored procedure "${procRawName}" does not exist.`,
          'Define the procedure first using CREATE PROCEDURE before calling it.',
          clean,
          allStatements,
          startTime,
          totalRowsReturned,
          totalRowsAffected,
          mutatedAnyDb,
        );
      }

      const rawArgsStr = (callMatch[2] ?? callMatch[4] ?? '').trim();
      const rawArgs = rawArgsStr ? splitTopLevelCommas(rawArgsStr) : [];
      const localVars = new Map<string, SqlCellValue>(activeVars);
      const localBareParams = new Set<string>(bareParams ? Array.from(bareParams) : []);
      const outBindings: Array<{ paramKey: string; sessionVarKey: string }> = [];

      for (let idx = 0; idx < procDef.params.length; idx++) {
        const param = procDef.params[idx];
        localBareParams.add(param.name);
        const argRaw = rawArgs[idx]?.trim();
        if (argRaw && /^@[a-zA-Z_][a-zA-Z0-9_]*$/.test(argRaw) && param.mode !== 'IN') {
          outBindings.push({
            paramKey: param.name,
            sessionVarKey: argRaw.slice(1).toLowerCase(),
          });
        }
        if (argRaw) {
          const evalArg = await evaluateScalarExpr(argRaw, adapter, activeVars, bareParams);
          if (!evalArg.ok) return evalArg.error;
          localVars.set(param.name, evalArg.value);
        } else if (param.defaultExpr) {
          const evalDef = await evaluateScalarExpr(param.defaultExpr, adapter, localVars);
          if (!evalDef.ok) return evalDef.error;
          localVars.set(param.name, evalDef.value);
        } else {
          localVars.set(param.name, null);
        }
      }

      const procStatements = splitProceduralStatements(procDef.body);

      const executeBlock = async (stmts: string[]): Promise<QueryExecutionResult | null> => {
        for (const pStmt of stmts) {
          const pClean = stripLeadingComments(pStmt);
          if (!pClean) continue;

          // Procedural IF ... THEN ... [ELSEIF ... THEN ...] [ELSE ...] END IF
          const branches = parseIfStatement(pClean);
          if (branches) {
            for (const branch of branches) {
              if (branch.condition === null) {
                const branchRes = await executeBlock(splitProceduralStatements(branch.body));
                if (branchRes?.status === 'error') return branchRes;
                break;
              }
              const condEval = await evaluateScalarExpr(
                `CASE WHEN (${branch.condition}) THEN 1 ELSE 0 END`,
                adapter,
                localVars,
                localBareParams,
              );
              if (!condEval.ok) return condEval.error;
              if (Number(condEval.value) === 1) {
                const branchRes = await executeBlock(splitProceduralStatements(branch.body));
                if (branchRes?.status === 'error') return branchRes;
                break;
              }
            }
            continue;
          }

          // Procedural WHILE cond DO ... END WHILE (capped at 500 iterations for safety)
          const whileMatch = /^WHILE\s+([\s\S]+?)\s+DO\s+([\s\S]+)\s+END\s+WHILE\s*;?$/i.exec(pClean);
          if (whileMatch) {
            const condExpr = whileMatch[1];
            const loopBody = splitProceduralStatements(whileMatch[2]);
            for (let iter = 0; iter < 500; iter++) {
              const condEval = await evaluateScalarExpr(
                `CASE WHEN (${condExpr}) THEN 1 ELSE 0 END`,
                adapter,
                localVars,
                localBareParams,
              );
              if (!condEval.ok) return condEval.error;
              if (Number(condEval.value) !== 1) break;
              const iterRes = await executeBlock(loopBody);
              if (iterRes?.status === 'error') return iterRes;
            }
            continue;
          }

          const stepRes = await runSqlWithWorkspaceCommands(pClean, adapter, callbacks, {
            localVars,
            bareParams: localBareParams,
          });
          allStatements.push(...stepRes.statements);
          totalRowsReturned += stepRes.totalRowsReturned;
          totalRowsAffected += stepRes.totalRowsAffected;
          if (stepRes.mutatedDatabase) mutatedAnyDb = true;
          if (stepRes.status === 'error') return stepRes;
        }
        return null;
      };

      const procErr = await executeBlock(procStatements);
      if (procErr) return procErr;

      // Sync OUT / INOUT parameters back into session variables
      for (const outB of outBindings) {
        sessionVars.set(outB.sessionVarKey, localVars.get(outB.paramKey) ?? null);
      }

      continue;
    }

    // 0h. ALTER TABLE ... MODIFY|ALTER COLUMN (SQLite dynamic typing compatibility no-op)
    if (
      /^ALTER\s+TABLE\s+\S+\s+(?:MODIFY\s+(?:COLUMN\s+)?|ALTER\s+COLUMN\s+)[\s\S]+$/i.test(clean)
    ) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;
      allStatements.push({
        statement: clean,
        columns: [],
        rows: [],
        rowsAffected: 0,
        isResultSet: false,
      });
      continue;
    }

    // 0i. SHOW PROCEDURE STATUS / SHOW WARNINGS / ERRORS / ENGINES / CHARSET / COLLATION / GRANTS
    if (/^SHOW\s+PROCEDURE\s+STATUS(?:\s+LIKE\s+('[^']+'|"[^"]+"))?\s*$/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;
      const likeMatch = /\bLIKE\s+('[^']+'|"[^"]+")/i.exec(clean);
      const matcher = likeMatch ? sqlLikeToRegex(likeMatch[1]) : null;
      const procs = Array.from(storedProcs.values()).filter((p) =>
        matcher ? matcher.test(p.name) : true,
      );
      const dbName = callbacks.getDatabases().find((d) => d.id === callbacks.getActiveDatabaseId())?.name ?? 'main';
      const rows = procs.map((p) => [
        dbName,
        p.name,
        'PROCEDURE',
        'sandbox_user@localhost',
        p.createdAt,
        p.params.map((x) => `${x.mode} ${x.name}`).join(', '),
      ]);
      allStatements.push({
        statement: clean,
        columns: ['Db', 'Name', 'Type', 'Definer', 'Created', 'Parameters'],
        rows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += rows.length;
      continue;
    }

    if (/^SHOW\s+(?:COUNT\s*\(\s*\*\s*\)\s+)?(WARNINGS|ERRORS)\s*$/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;
      allStatements.push({
        statement: clean,
        columns: ['Level', 'Code', 'Message'],
        rows: [],
        rowsAffected: 0,
        isResultSet: true,
      });
      continue;
    }

    if (/^SHOW\s+ENGINES\s*$/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;
      const rows: SqlCellValue[][] = [
        ['InnoDB', 'DEFAULT', 'Built-in compatibility mode (SQLite WASM transactional storage)', 'YES', 'YES', 'YES'],
        ['SQLite-WASM', 'YES', 'Native in-browser SQLite 3 storage engine', 'YES', 'YES', 'YES'],
      ];
      allStatements.push({
        statement: clean,
        columns: ['Engine', 'Support', 'Comment', 'Transactions', 'XA', 'Savepoints'],
        rows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += rows.length;
      continue;
    }

    if (/^SHOW\s+(?:CHARACTER\s+SET|CHARSET)(?:\s+LIKE\s+('[^']+'|"[^"]+"))?\s*$/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;
      const rows: SqlCellValue[][] = [
        ['utf8mb4', 'UTF-8 Unicode', 'utf8mb4_unicode_ci', 4],
        ['utf8', 'UTF-8 Unicode', 'utf8_general_ci', 3],
      ];
      allStatements.push({
        statement: clean,
        columns: ['Charset', 'Description', 'Default collation', 'Maxlen'],
        rows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += rows.length;
      continue;
    }

    if (/^SHOW\s+COLLATION(?:\s+LIKE\s+('[^']+'|"[^"]+"))?\s*$/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;
      const rows: SqlCellValue[][] = [
        ['utf8mb4_unicode_ci', 'utf8mb4', 224, 'Yes', 'Yes', 8],
        ['utf8mb4_general_ci', 'utf8mb4', 45, '', 'Yes', 1],
      ];
      allStatements.push({
        statement: clean,
        columns: ['Collation', 'Charset', 'Id', 'Default', 'Compiled', 'Sortlen'],
        rows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += rows.length;
      continue;
    }

    if (/^SHOW\s+GRANTS(?:\s+FOR\s+[\s\S]+)?\s*$/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;
      allStatements.push({
        statement: clean,
        columns: ['Grants for sandbox_user@localhost'],
        rows: [["GRANT ALL PRIVILEGES ON *.* TO 'sandbox_user'@'localhost'"]],
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += 1;
      continue;
    }

    // 1. CREATE DATABASE [IF NOT EXISTS] name [DEFAULT CHARACTER SET ...]
    const createDbMatch =
      /^CREATE\s+(?:DATABASE|SCHEMA)\s+(IF\s+NOT\s+EXISTS\s+)?([^\s;]+)(?:\s+(?:DEFAULT\s+)?(?:CHARACTER\s+SET|CHARSET|COLLATE)\b[\s\S]*)?\s*$/i.exec(
        clean,
      );
    if (createDbMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      try {
        const ifNotExists = Boolean(createDbMatch[1]);
        const dbName = unquoteName(createDbMatch[2]);
        await callbacks.createDatabaseByName(dbName, ifNotExists);
        allStatements.push({
          statement: clean,
          columns: [],
          rows: [],
          rowsAffected: 1,
          isResultSet: false,
        });
        totalRowsAffected += 1;
        mutatedAnyDb = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          status: 'error',
          statements: allStatements,
          durationMs: Number((performance.now() - startTime).toFixed(2)),
          totalRowsReturned,
          totalRowsAffected,
          mutatedDatabase: mutatedAnyDb,
          error: {
            category: 'Execution Error',
            message: msg,
            rawMessage: msg,
            query: clean,
            line: 1,
            column: 1,
            hint: 'Check existing databases in the Explorer or use CREATE DATABASE IF NOT EXISTS.',
          },
        };
      }
      continue;
    }

    // 2. USE name
    const useMatch = /^USE\s+([^\s;]+)\s*$/i.exec(clean);
    if (useMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      try {
        const dbName = unquoteName(useMatch[1]);
        await callbacks.switchDatabaseByNameOrId(dbName);
        allStatements.push({
          statement: clean,
          columns: [],
          rows: [],
          rowsAffected: 0,
          isResultSet: false,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          status: 'error',
          statements: allStatements,
          durationMs: Number((performance.now() - startTime).toFixed(2)),
          totalRowsReturned,
          totalRowsAffected,
          mutatedDatabase: mutatedAnyDb,
          error: {
            category: 'Execution Error',
            message: msg,
            rawMessage: msg,
            query: clean,
            line: 1,
            column: 1,
            hint: 'Verify the database name in the Explorer or create it with CREATE DATABASE.',
          },
        };
      }
      continue;
    }

    // 3. DROP DATABASE [IF EXISTS] name
    const dropDbMatch = /^DROP\s+(?:DATABASE|SCHEMA)\s+(IF\s+EXISTS\s+)?([^\s;]+)\s*$/i.exec(clean);
    if (dropDbMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      try {
        const ifExists = Boolean(dropDbMatch[1]);
        const dbName = unquoteName(dropDbMatch[2]);
        await callbacks.dropDatabaseByName(dbName, ifExists);
        allStatements.push({
          statement: clean,
          columns: [],
          rows: [],
          rowsAffected: 1,
          isResultSet: false,
        });
        totalRowsAffected += 1;
        mutatedAnyDb = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          status: 'error',
          statements: allStatements,
          durationMs: Number((performance.now() - startTime).toFixed(2)),
          totalRowsReturned,
          totalRowsAffected,
          mutatedDatabase: mutatedAnyDb,
          error: {
            category: 'Execution Error',
            message: msg,
            rawMessage: msg,
            query: clean,
            line: 1,
            column: 1,
            hint: 'At least one database must remain active.',
          },
        };
      }
      continue;
    }

    // 4. SHOW DATABASES / SHOW SCHEMAS
    if (/^SHOW\s+(?:DATABASES|SCHEMAS)(?:\s+LIKE\s+('[^']+'|"[^"]+"))?\s*$/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const likeMatch = /\bLIKE\s+('[^']+'|"[^"]+")/i.exec(clean);
      const matcher = likeMatch ? sqlLikeToRegex(likeMatch[1]) : null;
      const dbs = callbacks.getDatabases();
      const activeId = callbacks.getActiveDatabaseId();
      const filtered = matcher ? dbs.filter((d) => matcher.test(d.name)) : dbs;
      const rows = filtered.map((d) => [d.name, d.id === activeId ? 'active' : 'idle']);
      allStatements.push({
        statement: clean,
        columns: ['Database', 'Status'],
        rows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += rows.length;
      continue;
    }

    // 5. SHOW [FULL] TABLES [FROM db] [LIKE 'pattern'] or Postgres \dt
    if (
      /^SHOW\s+(?:FULL\s+)?TABLES(?:\s+(?:FROM|IN)\s+[^\s]+)?(?:\s+LIKE\s+('[^']+'|"[^"]+"))?\s*$/i.test(
        clean,
      ) ||
      /^\\dt\s*$/i.test(clean)
    ) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const likeMatch = /\bLIKE\s+('[^']+'|"[^"]+")/i.exec(clean);
      const matcher = likeMatch ? sqlLikeToRegex(likeMatch[1]) : null;
      const tables: TableSummary[] = await adapter.listTables();
      const filtered = matcher ? tables.filter((t) => matcher.test(t.name)) : tables;
      const rows = filtered.map((t) => [t.name, t.type, t.schema, t.rowCount]);
      allStatements.push({
        statement: clean,
        columns: ['table_name', 'type', 'schema', 'row_count'],
        rows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += rows.length;
      continue;
    }

    // 6. SHOW TABLE STATUS [LIKE 'pattern']
    if (/^SHOW\s+TABLE\s+STATUS(?:\s+(?:FROM|IN)\s+[^\s]+)?(?:\s+LIKE\s+('[^']+'|"[^"]+"))?\s*$/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const likeMatch = /\bLIKE\s+('[^']+'|"[^"]+")/i.exec(clean);
      const matcher = likeMatch ? sqlLikeToRegex(likeMatch[1]) : null;
      const tables = await adapter.listTables();
      const filtered = matcher ? tables.filter((t) => matcher.test(t.name)) : tables;
      const rows = filtered.map((t) => [
        t.name,
        t.type === 'view' ? 'VIEW' : 'SQLite/InnoDB-Compat',
        'Dynamic',
        t.rowCount,
        t.columns.length,
        'utf8mb4_unicode_ci',
      ]);
      allStatements.push({
        statement: clean,
        columns: ['Name', 'Engine', 'Row_format', 'Rows', 'Columns', 'Collation'],
        rows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += rows.length;
      continue;
    }

    // 7. SHOW CREATE TABLE tbl
    const showCreateMatch = /^SHOW\s+CREATE\s+(?:TABLE|VIEW)\s+([^\s;]+)\s*$/i.exec(clean);
    if (showCreateMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const tableName = unquoteName(showCreateMatch[1]);
      const escaped = tableName.replace(/'/g, "''");
      const ddlRes = await adapter.execute(
        `SELECT name, sql FROM sqlite_master WHERE lower(name) = lower('${escaped}') AND sql IS NOT NULL LIMIT 1`,
      );
      const row = ddlRes.statements[0]?.rows[0];
      if (!row) {
        return makeMissingTableResult(
          tableName,
          clean,
          allStatements,
          startTime,
          totalRowsReturned,
          totalRowsAffected,
          mutatedAnyDb,
        );
      }
      allStatements.push({
        statement: clean,
        columns: ['Table', 'Create Table'],
        rows: [[row[0], row[1]]],
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += 1;
      continue;
    }

    // 8. SHOW [FULL] COLUMNS | FIELDS FROM tbl
    const showColsMatch =
      /^SHOW\s+(?:FULL\s+)?(?:COLUMNS|FIELDS)\s+(?:FROM|IN)\s+([^\s;]+)(?:\s+(?:FROM|IN)\s+[^\s;]+)?\s*$/i.exec(
        clean,
      );
    if (showColsMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const tableName = unquoteName(showColsMatch[1]);
      const desc = await buildDescribeRows(tableName, true);
      if (!desc) {
        return makeMissingTableResult(
          tableName,
          clean,
          allStatements,
          startTime,
          totalRowsReturned,
          totalRowsAffected,
          mutatedAnyDb,
        );
      }
      allStatements.push({
        statement: clean,
        columns: desc.columns,
        rows: desc.rows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += desc.rows.length;
      continue;
    }

    // 9. SHOW INDEX | INDEXES | KEYS FROM tbl
    const showIdxMatch =
      /^SHOW\s+(?:INDEX|INDEXES|KEYS)\s+(?:FROM|IN)\s+([^\s;]+)(?:\s+(?:FROM|IN)\s+[^\s;]+)?\s*$/i.exec(
        clean,
      );
    if (showIdxMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const tableName = unquoteName(showIdxMatch[1]);
      const cols = await adapter.describeTable(tableName, 'main');
      if (cols.length === 0) {
        return makeMissingTableResult(
          tableName,
          clean,
          allStatements,
          startTime,
          totalRowsReturned,
          totalRowsAffected,
          mutatedAnyDb,
        );
      }

      const safeTbl = tableName.replace(/"/g, '""');
      const idxListRes = await adapter.execute(`PRAGMA index_list("${safeTbl}")`);
      const idxRows = idxListRes.statements[0]?.rows ?? [];
      const outRows: SqlCellValue[][] = [];

      for (const idxRow of idxRows) {
        const idxName = String(idxRow[1] ?? '');
        const isUnique = Number(idxRow[2] ?? 0) === 1;
        const safeIdx = idxName.replace(/"/g, '""');
        const infoRes = await adapter.execute(`PRAGMA index_info("${safeIdx}")`);
        const infoRows = infoRes.statements[0]?.rows ?? [];
        for (const colRow of infoRows) {
          outRows.push([
            tableName,
            isUnique ? 0 : 1,
            idxName,
            Number(colRow[0] ?? 0) + 1,
            colRow[2] ?? '',
            'BTREE',
          ]);
        }
      }

      for (const pkCol of cols.filter((c) => c.primaryKey)) {
        const alreadyListed = outRows.some(
          (r) => String(r[4]).toLowerCase() === pkCol.name.toLowerCase(),
        );
        if (!alreadyListed) {
          outRows.unshift([tableName, 0, 'PRIMARY', 1, pkCol.name, 'BTREE']);
        }
      }

      allStatements.push({
        statement: clean,
        columns: ['Table', 'Non_unique', 'Key_name', 'Seq_in_index', 'Column_name', 'Index_type'],
        rows: outRows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += outRows.length;
      continue;
    }

    // 10. SHOW VARIABLES / SHOW STATUS / SHOW TRIGGERS / SHOW VIEWS
    const showVarsMatch =
      /^SHOW\s+(?:GLOBAL\s+|SESSION\s+)?(VARIABLES|STATUS)(?:\s+LIKE\s+('[^']+'|"[^"]+"))?\s*$/i.exec(
        clean,
      );
    if (showVarsMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const kind = showVarsMatch[1].toUpperCase();
      const matcher = showVarsMatch[2] ? sqlLikeToRegex(showVarsMatch[2]) : null;
      const pairs: [string, string][] =
        kind === 'STATUS'
          ? [
              ['Connections', '1'],
              ['Threads_connected', '1'],
              ['Engine_mode', 'Built-in Local SQL Compiler & Sandbox'],
              ['Tables_count', String((await adapter.listTables()).length)],
              ['Stored_procedures', String(storedProcs.size)],
            ]
          : [
              ['version', '8.0.36-SQLLabs-Sandbox'],
              ['version_comment', 'SQL Labs Built-in Compatibility Engine'],
              ['character_set_client', 'utf8mb4'],
              ['character_set_connection', 'utf8mb4'],
              ['collation_connection', 'utf8mb4_unicode_ci'],
              ['sql_mode', 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'],
              ['autocommit', 'ON'],
              ['lower_case_table_names', '1'],
              ['time_zone', 'UTC'],
            ];
      const filtered = matcher ? pairs.filter(([k]) => matcher.test(k)) : pairs;
      allStatements.push({
        statement: clean,
        columns: ['Variable_name', 'Value'],
        rows: filtered,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += filtered.length;
      continue;
    }

    if (/^SHOW\s+(VIEWS|TRIGGERS)\s*$/i.test(clean)) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;
      const objType = /TRIGGERS/i.test(clean) ? 'trigger' : 'view';
      const res = await adapter.execute(
        `SELECT name, tbl_name, sql FROM sqlite_master WHERE type = '${objType}' ORDER BY name`,
      );
      const rows = res.statements[0]?.rows ?? [];
      allStatements.push({
        statement: clean,
        columns: ['Name', 'Table', 'Definition'],
        rows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += rows.length;
      continue;
    }

    // 11. DuckDB SUMMARIZE table
    const summarizeMatch = /^SUMMARIZE\s+([^\s;]+)\s*$/i.exec(clean);
    if (summarizeMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const tableName = unquoteName(summarizeMatch[1]);
      const cols = await adapter.describeTable(tableName, 'main');
      if (cols.length === 0) {
        return makeMissingTableResult(
          tableName,
          clean,
          allStatements,
          startTime,
          totalRowsReturned,
          totalRowsAffected,
          mutatedAnyDb,
        );
      }

      const safeTbl = tableName.replace(/"/g, '""');
      const summaryRows: SqlCellValue[][] = [];
      for (const col of cols) {
        const safeCol = col.name.replace(/"/g, '""');
        const q = `SELECT COUNT(*) AS cnt, COUNT(DISTINCT "${safeCol}") AS approx_unique, MIN("${safeCol}") AS min_v, MAX("${safeCol}") AS max_v, AVG(CASE WHEN typeof("${safeCol}") IN ('integer','real') THEN "${safeCol}" ELSE NULL END) AS avg_v, SUM(CASE WHEN "${safeCol}" IS NULL THEN 1 ELSE 0 END) AS nulls FROM "${safeTbl}"`;
        const statRes = await adapter.execute(q);
        const r = statRes.statements[0]?.rows[0] ?? [0, 0, null, null, null, 0];
        const total = Number(r[0] ?? 0);
        const nulls = Number(r[5] ?? 0);
        const nullPct = total > 0 ? `${((nulls / total) * 100).toFixed(1)}%` : '0.0%';
        const avgVal = r[4] !== null && r[4] !== undefined ? Number(Number(r[4]).toFixed(2)) : null;
        summaryRows.push([col.name, col.type || 'TEXT', r[2], r[3], r[1], avgVal, total, nullPct]);
      }

      allStatements.push({
        statement: clean,
        columns: ['column_name', 'column_type', 'min', 'max', 'approx_unique', 'avg', 'count', 'null_percentage'],
        rows: summaryRows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += summaryRows.length;
      continue;
    }

    // 12. DESCRIBE table / DESC table / EXPLAIN table / Postgres \d table / T-SQL EXEC sp_help table
    const describeMatch =
      /^(?:(?:DESCRIBE|DESC)\s+([^\s;]+)|EXPLAIN\s+(?!SELECT\b|WITH\b|INSERT\b|UPDATE\b|DELETE\b|QUERY\b)([^\s;]+)|\\d\+?\s+([^\s;]+)|(?:EXEC(?:UTE)?\s+)?sp_(?:help|columns)\s+([^\s;]+))\s*$/i.exec(
        clean,
      );
    if (describeMatch) {
      const flushed = await flushSqliteBuffer();
      if (flushed?.status === 'error') return flushed;

      const rawTarget =
        describeMatch[1] || describeMatch[2] || describeMatch[3] || describeMatch[4];
      const tableName = unquoteName(rawTarget);
      const desc = await buildDescribeRows(tableName, false);
      if (!desc) {
        return makeMissingTableResult(
          tableName,
          clean,
          allStatements,
          startTime,
          totalRowsReturned,
          totalRowsAffected,
          mutatedAnyDb,
        );
      }
      allStatements.push({
        statement: clean,
        columns: desc.columns,
        rows: desc.rows,
        rowsAffected: 0,
        isResultSet: true,
      });
      totalRowsReturned += desc.rows.length;
      continue;
    }

    // Otherwise substitute active @variables / procedure params and queue for SQLite execution
    const resolvedChunk = substituteVariables(chunk, activeVars, bareParams);
    sqliteBuffer.push(resolvedChunk);
  }

  const finalFlush = await flushSqliteBuffer();
  if (finalFlush?.status === 'error') {
    return {
      ...finalFlush,
      statements: allStatements,
      totalRowsReturned,
      totalRowsAffected,
      mutatedDatabase: mutatedAnyDb,
      durationMs: Number((performance.now() - startTime).toFixed(2)),
    };
  }

  return {
    status: 'success',
    statements: allStatements,
    durationMs: Number((performance.now() - startTime).toFixed(2)),
    totalRowsReturned,
    totalRowsAffected,
    mutatedDatabase: mutatedAnyDb,
  };
}
