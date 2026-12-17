import type { SqlDialect } from './types';

export interface SqlDialectMeta {
  id: SqlDialect;
  label: string;
  shortLabel: string;
  formatterLanguage: 'sqlite' | 'mysql' | 'postgresql' | 'transactsql' | 'plsql' | 'sql';
  executionNote: string;
  sampleSql: string;
}

export const SQL_DIALECTS: SqlDialectMeta[] = [
  {
    id: 'sqlite',
    label: 'SQLite 3',
    shortLabel: 'SQLite',
    formatterLanguage: 'sqlite',
    executionNote: 'Native in-browser SQLite 3 WebAssembly engine.',
    sampleSql: `SELECT
  d.dept_name AS department,
  COUNT(e.emp_id) AS headcount,
  ROUND(AVG(e.salary), 0) AS avg_salary
FROM departments d
LEFT JOIN employees e ON d.dept_id = e.dept_id
GROUP BY d.dept_id, d.dept_name
ORDER BY avg_salary DESC;`,
  },
  {
    id: 'mysql',
    label: 'MySQL 8',
    shortLabel: 'MySQL',
    formatterLanguage: 'mysql',
    executionNote:
      'Runs on connected local MySQL server or 100% built-in MySQL 8 compiler (SHOW, variables, stored procedures, CONCAT, IF, DATE_FORMAT, AUTO_INCREMENT, ON DUPLICATE KEY).',
    sampleSql: `-- MySQL 8 compatibility showcase
SELECT
  CONCAT(e.first_name, ' ', e.last_name) AS full_name,
  d.dept_name,
  IF(e.salary >= 180000, 'Senior', 'Core') AS band,
  DATE_FORMAT(e.hire_date, '%b %Y') AS hired,
  DATEDIFF(CURDATE(), e.hire_date) AS days_employed
FROM employees e
JOIN departments d ON e.dept_id = d.dept_id
ORDER BY e.salary DESC
LIMIT 10;`,
  },
  {
    id: 'postgresql',
    label: 'PostgreSQL',
    shortLabel: 'Postgres',
    formatterLanguage: 'postgresql',
    executionNote:
      'Built-in PostgreSQL compiler: ::casts, ILIKE, EXTRACT(), DATE_TRUNC(), SPLIT_PART(), STRING_AGG(), SERIAL, \\dt & \\d.',
    sampleSql: `-- PostgreSQL compatibility showcase
SELECT
  e.first_name || ' ' || e.last_name AS full_name,
  d.dept_name,
  e.salary::varchar(20) AS salary_label,
  EXTRACT(YEAR FROM e.hire_date) AS hire_year,
  SPLIT_PART(e.email, '@', 2) AS email_domain
FROM employees e
JOIN departments d ON e.dept_id = d.dept_id
WHERE d.dept_name ILIKE 'eng%'
ORDER BY e.salary DESC;`,
  },
  {
    id: 'tsql',
    label: 'SQL Server (T-SQL)',
    shortLabel: 'T-SQL',
    formatterLanguage: 'transactsql',
    executionNote:
      'Built-in T-SQL compiler: TOP N, DECLARE @var, SELECT INTO #tmp, EXEC procedures, DATEDIFF/DATEADD, CONVERT(), ISNULL(), dbo. & GO.',
    sampleSql: `-- SQL Server (T-SQL) compatibility showcase
SELECT TOP 5
  [first_name] + ' ' + [last_name] AS employee_name,
  LEN([email]) AS email_length,
  ISNULL([role], 'Member') AS role_title,
  DATEDIFF(day, [hire_date], GETDATE()) AS days_employed
FROM dbo.employees
ORDER BY [salary] DESC;`,
  },
  {
    id: 'oracle',
    label: 'Oracle SQL',
    shortLabel: 'Oracle',
    formatterLanguage: 'plsql',
    executionNote:
      'Built-in Oracle SQL compiler: FROM DUAL, NVL(), NVL2(), DECODE(), SYSDATE, MINUS, ROWNUM <= N, FETCH FIRST N ROWS ONLY.',
    sampleSql: `-- Oracle SQL compatibility showcase
SELECT
  first_name || ' ' || last_name AS employee_name,
  NVL2(manager_id, 'Reports to Lead', 'Department Head') AS hierarchy,
  DECODE(dept_id, 1, 'Tech', 2, 'Design', 3, 'Data', 'Business') AS division,
  ADD_MONTHS(hire_date, 6) AS review_date
FROM employees
WHERE ROWNUM <= 5;`,
  },
  {
    id: 'duckdb',
    label: 'DuckDB',
    shortLabel: 'DuckDB',
    formatterLanguage: 'postgresql',
    executionNote:
      'Built-in DuckDB compiler: SUMMARIZE table, QUALIFY, ILIKE, LIST_AGG(), TRY_CAST(), DATE_TRUNC(), and ::casts.',
    sampleSql: `-- DuckDB analytical compatibility showcase
SUMMARIZE employees;`,
  },
  {
    id: 'msaccess',
    label: 'MS Access SQL',
    shortLabel: 'MS Access',
    formatterLanguage: 'transactsql',
    executionNote:
      'Built-in MS Access compiler: TOP N, IIF(), NZ(), & string concat, #date# literals, UCASE/LCASE/MID, YESNO & AUTOINCREMENT.',
    sampleSql: `-- MS Access SQL compatibility showcase
SELECT TOP 5
  UCASE(first_name) & ' ' & last_name AS full_name,
  NZ(manager_id, 0) AS mgr_id,
  IIF(salary >= 180000, 'Executive', 'Standard') AS tier
FROM employees
WHERE hire_date >= #2020-01-01#
ORDER BY salary DESC;`,
  },
];

export function getSqlDialectMeta(dialect: SqlDialect): SqlDialectMeta {
  return SQL_DIALECTS.find((d) => d.id === dialect) ?? SQL_DIALECTS[0];
}

function maskSingleQuotedLiterals(sql: string): {
  masked: string;
  literals: string[];
} {
  const literals: string[] = [];
  let masked = '';
  let buf = '';
  let inSingle = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingle && sql[i + 1] === "'") {
        buf += "''";
        i++;
        continue;
      }
      if (inSingle) {
        buf += ch;
        const token = `__SQLLABS_STR_${literals.length}__`;
        literals.push(buf);
        masked += token;
        buf = '';
        inSingle = false;
      } else {
        buf = ch;
        inSingle = true;
      }
    } else if (inSingle && ch === '\\' && i + 1 < sql.length) {
      const next = sql[i + 1];
      if (next === "'") {
        // SQLite uses '' instead of \'
        buf += "''";
        i++;
      } else if (next === '\\') {
        buf += '\\';
        i++;
      } else {
        buf += ch + next;
        i++;
      }
    } else if (inSingle) {
      buf += ch;
    } else {
      masked += ch;
    }
  }

  if (inSingle && buf) {
    masked += buf;
  }

  return { masked, literals };
}

function restoreLiterals(sql: string, literals: string[]): string {
  return sql.replace(/__SQLLABS_STR_(\d+)__/g, (_m, idxStr: string) => {
    const idx = Number(idxStr);
    return literals[idx] ?? '';
  });
}

function findMatchingParen(str: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelCommas(argsStr: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < argsStr.length; i++) {
    const ch = argsStr[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(argsStr.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = argsStr.slice(start).trim();
  if (tail.length > 0 || parts.length > 0) {
    parts.push(tail);
  }
  return parts;
}

/**
 * Rewrites invocations of a function `fnName(...)` inside `str` using balanced parentheses
 * so nested function calls inside arguments work reliably.
 */
function rewriteFunctionCalls(
  str: string,
  fnName: string,
  replacer: (innerArgs: string, matchedName: string) => string,
): string {
  const regex = new RegExp(`(?<![a-zA-Z0-9_])(${fnName})\\s*\\(`, 'gi');
  let out = str;
  let searchFrom = 0;

  while (true) {
    regex.lastIndex = searchFrom;
    const match = regex.exec(out);
    if (!match) break;

    const matchStart = match.index;
    const openParenIdx = matchStart + match[0].length - 1;
    const closeParenIdx = findMatchingParen(out, openParenIdx);
    if (closeParenIdx === -1) {
      searchFrom = openParenIdx + 1;
      continue;
    }

    const rawInner = out.slice(openParenIdx + 1, closeParenIdx);
    // Recursively transform nested calls inside arguments first
    const transformedInner = rewriteFunctionCalls(rawInner, fnName, replacer);
    const replacement = replacer(transformedInner, match[1]);

    out = out.slice(0, matchStart) + replacement + out.slice(closeParenIdx + 1);
    searchFrom = matchStart + replacement.length;
  }

  return out;
}

function mapTargetTypeToSqlite(rawType: string): string {
  const t = rawType.trim().toUpperCase();
  if (
    /INT|SIGNED|UNSIGNED|YEAR|BIT|TINYINT|SMALLINT|MEDIUMINT|BIGINT|SERIAL/.test(t)
  ) {
    return 'INTEGER';
  }
  if (/DECIMAL|NUMERIC|MONEY|NUMBER|DEC|FIXED/.test(t)) {
    return 'NUMERIC';
  }
  if (/FLOAT|DOUBLE|REAL/.test(t)) {
    return 'REAL';
  }
  if (/BLOB|BINARY|VARBINARY|BYTEA/.test(t)) {
    return 'BLOB';
  }
  return 'TEXT';
}

function normalizeSqliteColumnTypes(fragment: string, dialect: SqlDialect): string {
  let rest = fragment
    .replace(/\bAUTO_?INCREMENT\b/gi, '')
    .replace(/\bIDENTITY\s*\(\s*\d+\s*,\s*\d+\s*\)/gi, '')
    .replace(/\bGENERATED\s+(?:ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY\b/gi, '')
    .replace(/\bUNSIGNED\b/gi, '')
    .replace(/\bZEROFILL\b/gi, '')
    .replace(/\bON\s+UPDATE\s+CURRENT_TIMESTAMP(?:\(\s*\d*\s*\))?/gi, '')
    .replace(/\b(?:CHARACTER\s+SET|CHARSET)\s+\w+/gi, '')
    .replace(/\bCOLLATE\s+[\w_]+/gi, '')
    .replace(/\bCOMMENT\s+__SQLLABS_STR_\d+__/gi, '')
    .replace(/\bUSING\s+\w+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  rest = rest
    .replace(/\b(?:TINYINT|SMALLINT|MEDIUMINT|BIGINT|INT|INTEGER)\s*\(\s*\d+\s*\)/gi, 'INTEGER')
    .replace(/\b(?:BIGSERIAL|SMALLSERIAL|SERIAL)\b/gi, 'INTEGER')
    .replace(/\b(?:TINYINT|SMALLINT|MEDIUMINT|BIGINT)\b/gi, 'INTEGER')
    .replace(/\b(?:NVARCHAR2?|VARCHAR2?|NCHAR|CHAR)\s*\(\s*(?:\d+|MAX)\s*\)/gi, 'TEXT')
    .replace(/\b(?:TINYTEXT|MEDIUMTEXT|LONGTEXT|CLOB|NTEXT|UNIQUEIDENTIFIER|UUID)\b/gi, 'TEXT')
    .replace(/\b(?:ENUM|SET)\s*\([^)]*\)/gi, 'TEXT')
    .replace(/\b(?:DOUBLE(?:\s+PRECISION)?|FLOAT)(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?/gi, 'REAL')
    .replace(/\b(?:NUMBER)\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\)/gi, 'NUMERIC')
    .replace(/\b(?:NUMBER)\b/gi, 'NUMERIC')
    .replace(/\b(?:DATETIME2?|TIMESTAMP(?:TZ)?)\s*\(\s*\d+\s*\)/gi, 'TEXT')
    .replace(/\b(?:DATETIME2?|DATETIMEOFFSET|SMALLDATETIME)\b/gi, 'TEXT')
    .replace(/\b(?:TINYBLOB|MEDIUMBLOB|LONGBLOB|BYTEA|VARBINARY\s*\([^)]*\))\b/gi, 'BLOB')
    .replace(/\b(?:BIT|BOOLEAN|BOOL|YESNO)\b/gi, 'INTEGER')
    .replace(/\b(?:YEAR)\s*\(\s*\d+\s*\)/gi, 'INTEGER')
    .replace(/\bJSONB?\b/gi, 'TEXT');

  if (dialect === 'msaccess') {
    rest = rest.replace(/\bMEMO\b/gi, 'TEXT').replace(/\bCURRENCY\b/gi, 'REAL');
  }

  return rest.replace(/\s+/g, ' ').trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeCustomDelimiters(maskedSql: string): string {
  const lines = maskedSql.split(/\r?\n/);
  let activeDelim = ';';
  const outLines: string[] = [];

  for (const line of lines) {
    const delimMatch = /^\s*DELIMITER\s+(\S+)\s*$/i.exec(line);
    if (delimMatch) {
      activeDelim = delimMatch[1];
      continue;
    }

    if (activeDelim !== ';') {
      const trimmed = line.trim();
      if (!trimmed.startsWith('--') && !trimmed.startsWith('/*')) {
        const escaped = escapeRegExp(activeDelim);
        const tailRegex = new RegExp(`${escaped}(\\s*(?:--.*)?)$`);
        if (tailRegex.test(line)) {
          outLines.push(line.replace(tailRegex, ';$1'));
          continue;
        }
      }
    }

    outLines.push(line);
  }

  return outLines.join('\n');
}

function normalizeAlterTables(sql: string, dialect: SqlDialect): string {
  let out = sql;

  // ALTER TABLE tbl DROP INDEX|KEY idx
  out = out.replace(
    /\bALTER\s+TABLE\s+([^\s;]+)\s+DROP\s+(?:INDEX|KEY)\s+([^\s;]+)/gi,
    'DROP INDEX IF EXISTS $2',
  );

  // ALTER TABLE tbl CHANGE [COLUMN] old new type_def -> RENAME COLUMN old TO new
  out = out.replace(
    /\bALTER\s+TABLE\s+([^\s;]+)\s+CHANGE\s+(?:COLUMN\s+)?([^\s]+)\s+([^\s]+)\s+[^;]+/gi,
    'ALTER TABLE $1 RENAME COLUMN $2 TO $3',
  );

  // ALTER TABLE tbl ADD [CONSTRAINT name] UNIQUE [KEY|INDEX] [idx] (cols)
  out = out.replace(
    /\bALTER\s+TABLE\s+([^\s;]+)\s+ADD\s+(?:CONSTRAINT\s+([^\s]+)\s+)?UNIQUE\s*(?:KEY|INDEX)?\s*([^\s(]+)?\s*\(([^)]+)\)/gi,
    (_m, tbl: string, cName: string | undefined, idxName: string | undefined, cols: string) => {
      const cleanTbl = tbl.replace(/["`[\]]/g, '');
      const cleanFirstCol = cols.split(',')[0].replace(/["`[\]\s]/g, '');
      const name = idxName || cName || `uq_${cleanTbl}_${cleanFirstCol}`;
      return `CREATE UNIQUE INDEX IF NOT EXISTS ${name} ON ${tbl} (${cols})`;
    },
  );

  // ALTER TABLE tbl ADD [FULLTEXT|SPATIAL] (INDEX|KEY) [idx] (cols)
  out = out.replace(
    /\bALTER\s+TABLE\s+([^\s;]+)\s+ADD\s+(?:(?:FULLTEXT|SPATIAL)\s+)?(?:INDEX|KEY)\s+([^\s(]+)?\s*\(([^)]+)\)/gi,
    (_m, tbl: string, idxName: string | undefined, cols: string) => {
      const cleanTbl = tbl.replace(/["`[\]]/g, '');
      const cleanFirstCol = cols.split(',')[0].replace(/["`[\]\s]/g, '');
      const name = idxName || `idx_${cleanTbl}_${cleanFirstCol}`;
      return `CREATE INDEX IF NOT EXISTS ${name} ON ${tbl} (${cols})`;
    },
  );

  // ALTER TABLE tbl ADD [COLUMN] col type [AFTER x | FIRST], ADD [COLUMN] ...
  out = out.replace(
    /\bALTER\s+TABLE\s+([^\s;]+)\s+(ADD\s+[^;]*?)(?=;|$)/gi,
    (fullMatch, tbl: string, body: string) => {
      if (/\b(?:FOREIGN\s+KEY|CHECK|PRIMARY\s+KEY)\b/i.test(body)) {
        return fullMatch;
      }
      const clauses = splitTopLevelCommas(body);
      const rewritten: string[] = [];
      for (const clause of clauses) {
        const addMatch = /^\s*ADD\s+(?:COLUMN\s+)?([^\s(]+)\s+([\s\S]+)$/i.exec(clause);
        if (!addMatch) {
          return fullMatch;
        }
        const colName = addMatch[1];
        let def = addMatch[2]
          .replace(/\bAFTER\s+[^\s,;]+/gi, '')
          .replace(/\bFIRST\b/gi, '');
        def = normalizeSqliteColumnTypes(def, dialect);
        rewritten.push(`ALTER TABLE ${tbl} ADD COLUMN ${colName} ${def}`);
      }
      return rewritten.join(';\n');
    },
  );

  return out;
}

function normalizeMultiTableUpdates(sql: string): string {
  return sql.replace(
    /\bUPDATE\s+([^\s,;]+)(?:\s+(?:AS\s+)?(?!SET\b|JOIN\b|INNER\b|LEFT\b|RIGHT\b|CROSS\b)([a-zA-Z_][a-zA-Z0-9_]*))?\s+((?:(?:INNER|LEFT|RIGHT|CROSS)\s+)?JOIN\s+[^;]*?)\bSET\s+([^;]*?)(?:\bWHERE\s+([^;]*?))?(?=;|$)/gi,
    (_full, tbl: string, alias: string | undefined, joinsRaw: string, setRaw: string, whereRaw?: string) => {
      const firstJoinMatch =
        /^(?:(?:INNER|LEFT|RIGHT|CROSS)\s+)?JOIN\s+([^;]+?)\s+ON\s+([^;]+?)(?=\s+(?:INNER|LEFT|RIGHT|CROSS)?\s*JOIN\b|$)/i.exec(
          joinsRaw.trim(),
        );
      if (!firstJoinMatch) return _full;

      const firstJoinedTable = firstJoinMatch[1].trim();
      const firstJoinCond = firstJoinMatch[2].trim();
      const restJoins = joinsRaw.trim().slice(firstJoinMatch[0].length).trim();

      const fromClause = restJoins ? `${firstJoinedTable} ${restJoins}` : firstJoinedTable;
      const targetNames = [
        tbl.replace(/["`[\]]/g, '').toLowerCase(),
        ...(alias ? [alias.replace(/["`[\]]/g, '').toLowerCase()] : []),
      ];

      const fixedSets = splitTopLevelCommas(setRaw).map((assign) => {
        const eqIdx = assign.indexOf('=');
        if (eqIdx === -1) return assign;
        let lhs = assign.slice(0, eqIdx).trim();
        const rhs = assign.slice(eqIdx + 1).trim();
        const dotIdx = lhs.indexOf('.');
        if (dotIdx !== -1) {
          const prefix = lhs.slice(0, dotIdx).replace(/["`[\]]/g, '').toLowerCase();
          if (targetNames.includes(prefix)) {
            lhs = lhs.slice(dotIdx + 1).trim();
          }
        }
        return `${lhs} = ${rhs}`;
      });

      const combinedWhere = whereRaw?.trim()
        ? `(${firstJoinCond}) AND (${whereRaw.trim()})`
        : firstJoinCond;

      const aliasPart = alias ? ` AS ${alias}` : '';
      return `UPDATE ${tbl}${aliasPart} SET ${fixedSets.join(', ')} FROM ${fromClause} WHERE ${combinedWhere}`;
    },
  );
}

function normalizeQualifyClauses(sql: string): string {
  return sql.replace(
    /\b(SELECT\s+[^;]*?)\bQUALIFY\s+([^;]*?)(?=(\s+(?:ORDER\s+BY|LIMIT|OFFSET)\b|;|$))/gi,
    (_full, selectCore: string, condRaw: string, trailingClause: string) => {
      let cond = condRaw.trim();
      let innerSelect = selectCore.trim();

      // If QUALIFY references a window function inline (e.g. QUALIFY ROW_NUMBER() OVER (...) = 1),
      // project it into the inner subquery as __sqllabs_qualify_0 so the outer WHERE can filter it.
      let winIdx = 0;
      const winRegex = /([a-zA-Z_][a-zA-Z0-9_]*\s*\([^)]*\)\s*OVER\s*\([^)]*\))/gi;
      const hoistedCols: string[] = [];
      cond = cond.replace(winRegex, (_m, winExpr: string) => {
        const colAlias = `__sqllabs_qualify_${winIdx++}`;
        hoistedCols.push(`${winExpr} AS ${colAlias}`);
        return colAlias;
      });

      if (hoistedCols.length > 0) {
        innerSelect = innerSelect.replace(
          /\bFROM\b/i,
          `, ${hoistedCols.join(', ')} FROM`,
        );
      }

      const trailing = trailingClause && trailingClause !== ';' ? trailingClause : '';
      return `SELECT * FROM (${innerSelect}) WHERE (${cond})${trailing}`;
    },
  );
}

/**
 * Normalizes CREATE TABLE statements across MySQL, PostgreSQL, T-SQL, Oracle, and Access
 * into valid SQLite DDL, extracting MySQL inline KEY/INDEX definitions into trailing
 * CREATE INDEX statements.
 */
function normalizeCreateTables(sql: string, dialect: SqlDialect): string {
  const regex = /\bCREATE\s+(TEMPORARY\s+|TEMP\s+)?TABLE\s+(IF\s+NOT\s+EXISTS\s+)?([^\s(]+)\s*\(/gi;
  let out = sql;
  let cursor = 0;

  while (true) {
    regex.lastIndex = cursor;
    const match = regex.exec(out);
    if (!match) break;

    const stmtStart = match.index;
    const openParenIdx = stmtStart + match[0].length - 1;
    const closeParenIdx = findMatchingParen(out, openParenIdx);
    if (closeParenIdx === -1) {
      cursor = openParenIdx + 1;
      continue;
    }

    const tempKw = match[1] ? 'TEMP ' : '';
    const ifNotExistsKw = match[2] ? 'IF NOT EXISTS ' : '';
    const rawTableName = match[3];
    const body = out.slice(openParenIdx + 1, closeParenIdx);

    // Inspect trailing table options up to ; or end
    let tailEnd = closeParenIdx + 1;
    while (tailEnd < out.length && out[tailEnd] !== ';') {
      tailEnd++;
    }
    const rawTail = out.slice(closeParenIdx + 1, tailEnd);
    const cleanedTail = rawTail
      .replace(/\bENGINE\s*=\s*\w+/gi, '')
      .replace(/\bAUTO_INCREMENT\s*=\s*\d+/gi, '')
      .replace(/\bDEFAULT\s+(?:CHARACTER\s+SET|CHARSET)\s*=?\s*\w+/gi, '')
      .replace(/\b(?:CHARACTER\s+SET|CHARSET)\s*=?\s*\w+/gi, '')
      .replace(/\bCOLLATE\s*=?\s*[\w_]+/gi, '')
      .replace(/\bCOMMENT\s*=?\s*__SQLLABS_STR_\d+__/gi, '')
      .replace(/\bROW_FORMAT\s*=\s*\w+/gi, '')
      .replace(/\bPACK_KEYS\s*=\s*\w+/gi, '')
      .replace(/\bON\s+PRIMARY\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

    const items = splitTopLevelCommas(body);
    const keptItems: string[] = [];
    const autoIncrementCols = new Set<string>();
    const standalonePrimaryKeyCols = new Set<string>();
    const trailingIndexes: string[] = [];

    // First pass: detect standalone PRIMARY KEY (col) and AUTO_INCREMENT columns
    for (const item of items) {
      const pkOnly = /^(?:CONSTRAINT\s+[^\s]+\s+)?PRIMARY\s+KEY\s*\(\s*([^)]+)\s*\)$/i.exec(
        item.trim(),
      );
      if (pkOnly) {
        const cols = splitTopLevelCommas(pkOnly[1]).map((c) =>
          c.replace(/["`[\]]/g, '').trim().toLowerCase(),
        );
        if (cols.length === 1) {
          standalonePrimaryKeyCols.add(cols[0]);
        }
      }
      if (/\bAUTO_?INCREMENT\b/i.test(item)) {
        const colMatch = /^\s*("[^"]+"|`[^`]+`|\[[^\]]+\]|[a-zA-Z_][a-zA-Z0-9_]*)/.exec(item);
        if (colMatch) {
          autoIncrementCols.add(colMatch[1].replace(/["`[\]]/g, '').trim().toLowerCase());
        }
      }
    }

    for (let item of items) {
      let trimmed = item.trim();
      if (!trimmed) continue;

      // 1. Extract MySQL KEY / INDEX / FULLTEXT KEY / SPATIAL KEY into trailing CREATE INDEX
      const idxMatch =
        /^(?:(?:FULLTEXT|SPATIAL)\s+)?(?:KEY|INDEX)\s+([^\s(]+)\s*\(([^)]+)\)(?:\s+USING\s+\w+)?(?:\s+COMMENT\s+__SQLLABS_STR_\d+__)?$/i.exec(
          trimmed,
        );
      if (idxMatch) {
        const idxName = idxMatch[1];
        const idxCols = idxMatch[2].replace(/\(\s*\d+\s*\)/g, '');
        trailingIndexes.push(
          `CREATE INDEX IF NOT EXISTS ${idxName} ON ${rawTableName} (${idxCols})`,
        );
        continue;
      }

      // MySQL UNIQUE KEY idx_name (cols) -> CONSTRAINT idx_name UNIQUE (cols)
      const uniqKeyMatch =
        /^UNIQUE\s+(?:KEY|INDEX)\s+([^\s(]+)\s*\(([^)]+)\)(?:\s+USING\s+\w+)?$/i.exec(
          trimmed,
        );
      if (uniqKeyMatch) {
        keptItems.push(`CONSTRAINT ${uniqKeyMatch[1]} UNIQUE (${uniqKeyMatch[2]})`);
        continue;
      }

      // Drop standalone PRIMARY KEY (col) if that column already uses AUTOINCREMENT
      const pkMatch = /^(?:CONSTRAINT\s+[^\s]+\s+)?PRIMARY\s+KEY\s*\(\s*([^)]+)\s*\)$/i.exec(
        trimmed,
      );
      if (pkMatch) {
        const cols = splitTopLevelCommas(pkMatch[1]).map((c) =>
          c.replace(/["`[\]]/g, '').trim().toLowerCase(),
        );
        if (cols.length === 1 && autoIncrementCols.has(cols[0])) {
          continue;
        }
        keptItems.push(trimmed);
        continue;
      }

      // Table-level CONSTRAINT / FOREIGN KEY / CHECK
      if (/^(?:CONSTRAINT|FOREIGN\s+KEY|UNIQUE|CHECK)\b/i.test(trimmed)) {
        trimmed = trimmed.replace(/\bON\s+UPDATE\s+CURRENT_TIMESTAMP\b/gi, '');
        keptItems.push(trimmed);
        continue;
      }

      // Column definition cleanup
      const colNameMatch = /^\s*("[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)\s+([\s\S]+)$/.exec(trimmed);
      if (colNameMatch) {
        const colNameRaw = colNameMatch[1];
        const colNorm = colNameRaw.replace(/["`[\]]/g, '').trim().toLowerCase();
        let rest = colNameMatch[2];

        const hasAutoInc =
          /\bAUTO_?INCREMENT\b/i.test(rest) ||
          /\bSERIAL\b|\bBIGSERIAL\b|\bSMALLSERIAL\b/i.test(rest) ||
          /\bIDENTITY\s*\(\s*\d+\s*,\s*\d+\s*\)/i.test(rest) ||
          /\bGENERATED\s+(?:ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY\b/i.test(rest);

        rest = normalizeSqliteColumnTypes(rest, dialect);

        if (hasAutoInc) {
          const hasInlinePk = /\bPRIMARY\s+KEY\b/i.test(rest);
          if (hasInlinePk || standalonePrimaryKeyCols.has(colNorm)) {
            rest = 'INTEGER PRIMARY KEY AUTOINCREMENT';
          } else {
            rest = rest.replace(/^\w+/, 'INTEGER');
          }
        }

        keptItems.push(`${colNameRaw} ${rest.replace(/\s+/g, ' ').trim()}`);
      } else {
        keptItems.push(trimmed);
      }
    }

    const rebuiltCreate = `CREATE ${tempKw}TABLE ${ifNotExistsKw}${rawTableName} (\n  ${keptItems.join(',\n  ')}\n)${
      cleanedTail ? ` ${cleanedTail}` : ''
    }`;
    const fullReplacement =
      trailingIndexes.length > 0
        ? `${rebuiltCreate};\n${trailingIndexes.join(';\n')}`
        : rebuiltCreate;

    out = out.slice(0, stmtStart) + fullReplacement + out.slice(tailEnd);
    cursor = stmtStart + fullReplacement.length;
  }

  return out;
}

/**
 * Translates dialect-specific SQL idioms into SQLite 3 compatible SQL
 * when executing inside the local browser sandbox.
 */
export function transpileDialectToSqlite(
  sql: string,
  dialect: SqlDialect,
): { sql: string; translated: boolean } {
  if (dialect === 'sqlite') {
    return { sql, translated: false };
  }

  const { masked, literals } = maskSingleQuotedLiterals(sql);
  let s = masked;

  // Strip MySQL dump conditional comments /*!40101 ... */ and apply custom DELIMITER blocks
  s = s.replace(/\/\*!\d*\s*[\s\S]*?\*\//g, '');
  s = normalizeCustomDelimiters(s);
  s = s.replace(/^\s*LOCK\s+TABLES\b[^;]*;?/gim, '');
  s = s.replace(/^\s*UNLOCK\s+TABLES\s*;?/gim, '');

  // T-SQL standalone GO batch separators, dbo. prefix, and #temp tables
  if (dialect === 'tsql') {
    s = s.replace(/^\s*GO\s*(?:--.*)?$/gim, '');
    s = s.replace(/(?:"dbo"|\[dbo\]|\bdbo)\./gi, '');
    s = s.replace(
      /\bSELECT\s+(DISTINCT\s+)?([^;]*?)\bINTO\s+#([a-zA-Z_][a-zA-Z0-9_]*)\s+FROM\s+([^;]*?)(?=;|$)/gi,
      (_m, dist: string | undefined, cols: string, tmp: string, rest: string) => {
        const d = dist ? 'DISTINCT ' : '';
        return `CREATE TEMP TABLE ${tmp} AS SELECT ${d}${cols.trim()} FROM ${rest.trim()}`;
      },
    );
    s = s.replace(/#([a-zA-Z_][a-zA-Z0-9_]*)/g, '$1');
  }

  // Backtick identifiers -> double quotes (MySQL / DuckDB)
  s = s.replace(/`([^`]+)`/g, '"$1"');

  // Bracket identifiers -> double quotes (T-SQL / MS Access)
  if (dialect === 'tsql' || dialect === 'msaccess') {
    s = s.replace(/\[([^\]]+)\]/g, '"$1"');
  }

  // MS Access date literals (#2024-01-15# or #01/15/2024#) & string concatenation `&`
  if (dialect === 'msaccess') {
    s = s.replace(/#(\d{1,2})\/(\d{1,2})\/(\d{4})#/g, (_m, mm: string, dd: string, yyyy: string) => {
      return `'${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}'`;
    });
    s = s.replace(/#(\d{4}-\d{1,2}-\d{1,2})#/g, "'$1'");
    s = s.replace(/\s+&\s+/g, ' || ');
  }

  // CREATE OR REPLACE VIEW / TABLE & CREATE TABLE ... LIKE ...
  s = s.replace(
    /\bCREATE\s+OR\s+REPLACE\s+VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)\s+AS\b/gi,
    'DROP VIEW IF EXISTS $1;\nCREATE VIEW $1 AS',
  );
  s = s.replace(
    /\bCREATE\s+OR\s+REPLACE\s+(TEMPORARY\s+|TEMP\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)/gi,
    (_m, tmp: string | undefined, tbl: string) =>
      `DROP TABLE IF EXISTS ${tbl};\nCREATE ${tmp ? 'TEMP ' : ''}TABLE ${tbl}`,
  );
  s = s.replace(
    /\bCREATE\s+(?:TEMPORARY\s+|TEMP\s+)?TABLE\s+(IF\s+NOT\s+EXISTS\s+)?([^\s(;]+)\s+LIKE\s+([^\s;]+)/gi,
    (_m, ifne: string | undefined, newTbl: string, oldTbl: string) =>
      `CREATE TABLE ${ifne ?? ''}${newTbl} AS SELECT * FROM ${oldTbl} WHERE 1 = 0`,
  );

  // Normalize CREATE TABLE blocks & ALTER TABLE idioms
  s = normalizeCreateTables(s, dialect);
  s = normalizeAlterTables(s, dialect);

  // DML & DDL idioms across flavors
  s = s.replace(/\bTRUNCATE\s+(?:TABLE\s+)?([^\s;]+)(?:\s+RESTART\s+IDENTITY)?(?:\s+CASCADE)?/gi, 'DELETE FROM $1');
  s = s.replace(/\bINSERT\s+IGNORE\s+INTO\b/gi, 'INSERT OR IGNORE INTO');

  // MySQL INSERT [OR IGNORE] INTO tbl SET col1 = v1, col2 = v2 [ON DUPLICATE KEY UPDATE ...]
  s = s.replace(
    /\b(INSERT\s+(?:OR\s+IGNORE\s+)?INTO|REPLACE\s+INTO)\s+([^\s(]+)\s+SET\s+([^;]*?)(?=\bON\s+DUPLICATE\s+KEY\s+UPDATE\b|;|$)/gi,
    (_m, verb: string, tbl: string, assignStr: string) => {
      const pairs = splitTopLevelCommas(assignStr);
      const cols: string[] = [];
      const vals: string[] = [];
      for (const pair of pairs) {
        const eqIdx = pair.indexOf('=');
        if (eqIdx === -1) continue;
        cols.push(pair.slice(0, eqIdx).trim());
        vals.push(pair.slice(eqIdx + 1).trim());
      }
      if (cols.length === 0) return _m;
      return `${verb} ${tbl} (${cols.join(', ')}) VALUES (${vals.join(', ')}) `;
    },
  );

  // MySQL INSERT INTO tbl (c1, c2, ...) VALUES ... ON DUPLICATE KEY UPDATE ...
  s = s.replace(
    /\bINSERT\s+INTO\s+([^\s(]+)\s*\(([^)]+)\)\s*([^;]*?)\bON\s+DUPLICATE\s+KEY\s+UPDATE\s+([^;]*?)(?=;|$)/gi,
    (_m, tbl: string, colsRaw: string, mid: string, updateRaw: string) => {
      const firstCol = splitTopLevelCommas(colsRaw)[0] ?? 'id';
      const rewrittenUpdate = updateRaw.replace(/\bVALUES\s*\(\s*([^)]+)\s*\)/gi, 'excluded.$1');
      return `INSERT INTO ${tbl} (${colsRaw}) ${mid.trim()} ON CONFLICT (${firstCol}) DO UPDATE SET ${rewrittenUpdate.trim()}`;
    },
  );

  // MySQL multi-table UPDATE tbl alias JOIN tbl2 alias2 ON cond SET ... [WHERE ...]
  s = normalizeMultiTableUpdates(s);

  // MySQL null-safe equals <=>, STRAIGHT_JOIN, RLIKE, lock hints, index cleanup
  s = s.replace(/<=>/g, ' IS ');
  s = s.replace(/\bSTRAIGHT_JOIN\b/gi, 'JOIN');
  s = s.replace(/\bRLIKE\b/gi, 'REGEXP');
  s = s.replace(/\bCREATE\s+(?:FULLTEXT|SPATIAL)\s+INDEX\b/gi, 'CREATE INDEX');
  s = s.replace(/\bDROP\s+INDEX\s+([^\s;]+)\s+ON\s+[^\s;]+/gi, 'DROP INDEX IF EXISTS $1');
  s = s.replace(/\bFOR\s+(?:UPDATE|SHARE)\b/gi, '');
  s = s.replace(/\bLOCK\s+IN\s+SHARE\s+MODE\b/gi, '');

  // Oracle FROM DUAL, MINUS, FETCH FIRST, ROWNUM <= N
  s = s.replace(/\bFROM\s+DUAL\b/gi, '');
  if (dialect === 'oracle') {
    s = s.replace(/\bMINUS\b/gi, 'EXCEPT');
    s = s.replace(
      /\bWHERE\s+ROWNUM\s*<=\s*(\d+)\b([^;]*?)(?=;|$)/gi,
      (_m, n: string, rest: string) => `WHERE 1=1 ${rest.trim()} LIMIT ${n}`,
    );
    s = s.replace(
      /\bAND\s+ROWNUM\s*<=\s*(\d+)\b([^;]*?)(?=;|$)/gi,
      (_m, n: string, rest: string) => `${rest.trim()} LIMIT ${n}`,
    );
    s = s.replace(/\bTO_NUMBER\s*\(\s*([^)]+)\s*\)/gi, 'CAST($1 AS REAL)');
    s = s.replace(/\bTO_DATE\s*\(\s*([^,)]+)(?:\s*,\s*[^)]+)?\s*\)/gi, 'STR_TO_DATE($1)');
  }
  s = s.replace(/\bFETCH\s+(?:FIRST|NEXT)\s+(\d+)\s+ROWS?\s+ONLY\b/gi, 'LIMIT $1');

  // DuckDB / Snowflake QUALIFY
  s = normalizeQualifyClauses(s);

  // @@ system variables when queried (skip LHS of SET @@var = ...)
  s = s.replace(/(?<!SET\s+(?:(?:GLOBAL|SESSION)\s+)?)@@version_comment\b/gi, `'SQL Labs Built-in Compatibility Engine'`);
  s = s.replace(/(?<!SET\s+(?:(?:GLOBAL|SESSION)\s+)?)@@version\b/gi, `VERSION()`);
  s = s.replace(/(?<!SET\s+(?:(?:GLOBAL|SESSION)\s+)?)@@sql_mode\b/gi, `'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'`);
  s = s.replace(/(?<!SET\s+(?:(?:GLOBAL|SESSION)\s+)?)@@autocommit\b/gi, `1`);
  s = s.replace(/(?<!SET\s+(?:(?:GLOBAL|SESSION)\s+)?)@@lower_case_table_names\b/gi, `1`);
  s = s.replace(/(?<!SET\s+(?:(?:GLOBAL|SESSION)\s+)?)@@identity\b/gi, `LAST_INSERT_ROWID()`);
  s = s.replace(/(?<!SET\s+(?:(?:GLOBAL|SESSION)\s+)?)@@rowcount\b/gi, `CHANGES()`);

  // T-SQL / MS Access: SELECT [DISTINCT] TOP (N) / TOP N ... -> SELECT [DISTINCT] ... LIMIT N
  if (dialect === 'tsql' || dialect === 'msaccess') {
    s = s.replace(
      /\bSELECT\s+(DISTINCT\s+)?TOP\s*\(?\s*(\d+)\s*\)?\s+([^;]*?)(?=;|$)/gi,
      (_match, distinctPart: string | undefined, n: string, rest: string) => {
        const d = distinctPart ? 'DISTINCT ' : '';
        return `SELECT ${d}${rest.trimEnd()} LIMIT ${n}`;
      },
    );
  }

  // PostgreSQL / DuckDB ::type casts -> CAST(expr AS SQLITE_TYPE)
  if (dialect === 'postgresql' || dialect === 'duckdb') {
    s = s.replace(
      /(\([^)]+\)|[a-zA-Z_][a-zA-Z0-9_."]*|\d+(?:\.\d+)?)\s*::\s*([a-zA-Z_]+(?:\s+precision)?(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?)/gi,
      (_m, expr: string, rawType: string) => {
        return `CAST(${expr} AS ${mapTargetTypeToSqlite(rawType)})`;
      },
    );
  }

  // Function-call rewrites using balanced parentheses (preserve procedural IF (...) THEN)
  s = rewriteFunctionCalls(s, 'IF', (inner) =>
    splitTopLevelCommas(inner).length >= 2 ? `IIF(${inner})` : `IF(${inner})`,
  );

  s = rewriteFunctionCalls(s, 'DATE_ADD|ADDDATE', (inner) => {
    const parts = splitTopLevelCommas(inner);
    if (parts.length === 2) {
      const intervalMatch = /^INTERVAL\s+(-?\d+)\s+([a-zA-Z_]+)$/i.exec(parts[1]);
      if (intervalMatch) {
        return `DATE_ADD(${parts[0]}, ${intervalMatch[1]}, '${intervalMatch[2].toUpperCase()}')`;
      }
      return `DATE_ADD(${parts[0]}, ${parts[1]}, 'DAY')`;
    }
    return `DATE_ADD(${inner})`;
  });

  s = rewriteFunctionCalls(s, 'DATE_SUB|SUBDATE', (inner) => {
    const parts = splitTopLevelCommas(inner);
    if (parts.length === 2) {
      const intervalMatch = /^INTERVAL\s+(-?\d+)\s+([a-zA-Z_]+)$/i.exec(parts[1]);
      if (intervalMatch) {
        return `DATE_SUB(${parts[0]}, ${intervalMatch[1]}, '${intervalMatch[2].toUpperCase()}')`;
      }
      return `DATE_SUB(${parts[0]}, ${parts[1]}, 'DAY')`;
    }
    return `DATE_SUB(${inner})`;
  });

  s = rewriteFunctionCalls(s, 'TIMESTAMPDIFF', (inner) => {
    const parts = splitTopLevelCommas(inner);
    if (parts.length === 3 && /^[a-zA-Z_]+$/.test(parts[0])) {
      return `TIMESTAMPDIFF('${parts[0].toUpperCase()}', ${parts[1]}, ${parts[2]})`;
    }
    return `TIMESTAMPDIFF(${inner})`;
  });

  s = rewriteFunctionCalls(s, 'EXTRACT', (inner) => {
    const m = /^([a-zA-Z_]+)\s+FROM\s+([\s\S]+)$/i.exec(inner.trim());
    if (m) {
      return `DATE_PART('${m[1].toUpperCase()}', ${m[2]})`;
    }
    return `DATE_PART(${inner})`;
  });

  s = rewriteFunctionCalls(s, 'POSITION', (inner) => {
    const m = /^([\s\S]+?)\s+IN\s+([\s\S]+)$/i.exec(inner.trim());
    if (m) {
      return `LOCATE(${m[1].trim()}, ${m[2].trim()})`;
    }
    return `LOCATE(${inner})`;
  });

  s = rewriteFunctionCalls(s, 'GROUP_CONCAT', (inner) => {
    // Convert GROUP_CONCAT([DISTINCT] expr [ORDER BY ...] [SEPARATOR sep])
    let cleaned = inner.replace(/\s+ORDER\s+BY\s+[\s\S]*?(?=\s+SEPARATOR\s+|$)/gi, '');
    const sepMatch = /^([\s\S]+?)\s+SEPARATOR\s+([\s\S]+)$/i.exec(cleaned.trim());
    if (sepMatch) {
      const exprPart = sepMatch[1].replace(/^\s*DISTINCT\s+/i, '');
      return `GROUP_CONCAT(${exprPart.trim()}, ${sepMatch[2].trim()})`;
    }
    return `GROUP_CONCAT(${cleaned.trim()})`;
  });

  s = rewriteFunctionCalls(s, 'STRING_AGG|LISTAGG|LIST_AGG', (inner) => {
    const cleaned = inner.replace(/\s+ORDER\s+BY\s+[\s\S]*$/i, '');
    return `GROUP_CONCAT(${cleaned})`;
  });
  s = s.replace(/\bWITHIN\s+GROUP\s*\([^)]*\)/gi, '');

  s = rewriteFunctionCalls(s, 'TRY_CAST|CAST', (inner) => {
    const m = /^([\s\S]+?)\s+AS\s+([a-zA-Z_0-9\s(),]+)$/i.exec(inner.trim());
    if (m) {
      return `CAST(${m[1].trim()} AS ${mapTargetTypeToSqlite(m[2])})`;
    }
    return `CAST(${inner})`;
  });

  if (dialect === 'tsql') {
    s = rewriteFunctionCalls(s, 'DATEDIFF', (inner) => {
      const parts = splitTopLevelCommas(inner);
      if (parts.length === 3) {
        const unit = parts[0].replace(/['"]/g, '').trim().toLowerCase();
        return `TSQL_DATEDIFF('${unit}', ${parts[1]}, ${parts[2]})`;
      }
      return `DATEDIFF(${inner})`;
    });
    s = rewriteFunctionCalls(s, 'DATEADD', (inner) => {
      const parts = splitTopLevelCommas(inner);
      if (parts.length === 3) {
        const unit = parts[0].replace(/['"]/g, '').trim().toLowerCase();
        return `TSQL_DATEADD('${unit}', ${parts[1]}, ${parts[2]})`;
      }
      return `DATEADD(${inner})`;
    });
    s = rewriteFunctionCalls(s, 'TRY_CONVERT|CONVERT', (inner) => {
      const parts = splitTopLevelCommas(inner);
      if (parts.length >= 2) {
        return `CAST(${parts[1]} AS ${mapTargetTypeToSqlite(parts[0])})`;
      }
      return `CAST(${inner})`;
    });
  } else if (dialect === 'mysql') {
    s = rewriteFunctionCalls(s, 'CONVERT', (inner) => {
      const usingMatch = /^([\s\S]+?)\s+USING\s+\w+$/i.exec(inner.trim());
      if (usingMatch) return usingMatch[1].trim();
      const parts = splitTopLevelCommas(inner);
      if (parts.length === 2) {
        return `CAST(${parts[0]} AS ${mapTargetTypeToSqlite(parts[1])})`;
      }
      return `CAST(${inner})`;
    });
  }

  // ILIKE -> LIKE
  s = s.replace(/\bILIKE\b/gi, 'LIKE');

  // Zero-arg & renamed scalar functions
  s = s.replace(/\b(?:NOW|GETDATE|GETUTCDATE|SYSDATETIME|SYSUTCDATETIME|UTC_TIMESTAMP)\s*\(\s*\)/gi, 'NOW()');
  s = s.replace(/\bSYSTIMESTAMP\b/gi, 'NOW()');
  s = s.replace(/\bSYSDATE\b(?!\s*\()/gi, 'NOW()');
  s = s.replace(/\bCURRENT_TIMESTAMP\s*\(\s*\)/gi, 'CURRENT_TIMESTAMP');
  s = s.replace(/\bCURDATE\s*\(\s*\)/gi, 'CURDATE()');
  s = s.replace(/\bCURRENT_DATE\b(?!\s*\()/gi, 'CURDATE()');
  s = s.replace(/\bCURTIME\s*\(\s*\)/gi, 'CURTIME()');
  s = s.replace(/\bISNULL\s*\(/gi, 'IFNULL(');
  s = s.replace(/\bNVL\s*\(/gi, 'IFNULL(');
  s = s.replace(/\bLEN\s*\(/gi, 'LENGTH(');
  s = s.replace(/\bDATALENGTH\s*\(/gi, 'LENGTH(');
  s = s.replace(/\bTRUE\b/gi, '1');
  s = s.replace(/\bFALSE\b/gi, '0');

  if (dialect === 'oracle') {
    s = s.replace(/\bTO_CHAR\s*\(\s*([^,)]+)\s*\)/gi, 'CAST($1 AS TEXT)');
    s = s.replace(/\bTO_CHAR\s*\(\s*([^,]+)\s*,\s*(__SQLLABS_STR_\d+__)\s*\)/gi, 'DATE_FORMAT($1, $2)');
  }

  const out = restoreLiterals(s, literals);
  return {
    sql: out,
    translated: out.trim() !== sql.trim(),
  };
}
