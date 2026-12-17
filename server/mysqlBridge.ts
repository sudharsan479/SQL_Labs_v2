import mysql from 'mysql2/promise';
import type {
  ColumnInfo,
  ForeignKeyInfo,
  MySqlConnectionConfig,
  QueryExecutionResult,
  QueryStatementResult,
  SqlCellValue,
  TableSummary,
} from '../src/engine/types';

function toConnectionOptions(cfg: MySqlConnectionConfig): mysql.ConnectionOptions {
  return {
    host: cfg.host || '127.0.0.1',
    port: Number(cfg.port) || 3306,
    user: cfg.user || 'root',
    password: cfg.password ?? '',
    database: cfg.database || undefined,
    multipleStatements: true,
    connectTimeout: 6000,
    ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined,
  };
}

export async function testMySqlConnection(cfg: MySqlConnectionConfig): Promise<{
  ok: boolean;
  version: string;
  databases: string[];
}> {
  const conn = await mysql.createConnection(toConnectionOptions(cfg));
  try {
    const [verRows] = await conn.query('SELECT VERSION() AS version');
    const [dbRows] = await conn.query('SHOW DATABASES');
    const version =
      Array.isArray(verRows) && verRows[0] && 'version' in (verRows[0] as Record<string, unknown>)
        ? String((verRows[0] as Record<string, unknown>).version)
        : 'MySQL';
    const databases = Array.isArray(dbRows)
      ? dbRows.map((r) => String(Object.values(r as Record<string, unknown>)[0] ?? ''))
      : [];
    return { ok: true, version, databases };
  } finally {
    await conn.end();
  }
}

export async function listMySqlSchema(cfg: MySqlConnectionConfig): Promise<TableSummary[]> {
  if (!cfg.database) {
    return [];
  }
  const conn = await mysql.createConnection(toConnectionOptions(cfg));
  try {
    const [tableRows] = await conn.query(
      `SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS
       FROM INFORMATION_SCHEMA.TABLES
       WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_NAME ASC`,
      [cfg.database],
    );

    const [colRows] = await conn.query(
      `SELECT TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_NAME ASC, ORDINAL_POSITION ASC`,
      [cfg.database],
    );

    const [fkRows] = await conn.query(
      `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
       FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
      [cfg.database],
    );

    const fkByTable = new Map<string, Map<string, ForeignKeyInfo>>();
    if (Array.isArray(fkRows)) {
      for (const raw of fkRows) {
        const r = raw as Record<string, unknown>;
        const tbl = String(r.TABLE_NAME ?? '');
        const col = String(r.COLUMN_NAME ?? '');
        if (!fkByTable.has(tbl)) fkByTable.set(tbl, new Map());
        fkByTable.get(tbl)!.set(col, {
          column: col,
          targetTable: String(r.REFERENCED_TABLE_NAME ?? ''),
          targetColumn: String(r.REFERENCED_COLUMN_NAME ?? ''),
        });
      }
    }

    const colsByTable = new Map<string, ColumnInfo[]>();
    if (Array.isArray(colRows)) {
      for (const raw of colRows) {
        const r = raw as Record<string, unknown>;
        const tbl = String(r.TABLE_NAME ?? '');
        const colName = String(r.COLUMN_NAME ?? '');
        if (!colsByTable.has(tbl)) colsByTable.set(tbl, []);
        colsByTable.get(tbl)!.push({
          cid: Number(r.ORDINAL_POSITION ?? 1) - 1,
          name: colName,
          type: String(r.DATA_TYPE ?? 'TEXT').toUpperCase(),
          notnull: String(r.IS_NULLABLE ?? 'YES') === 'NO',
          defaultValue: r.COLUMN_DEFAULT === null || r.COLUMN_DEFAULT === undefined ? null : String(r.COLUMN_DEFAULT),
          primaryKey: String(r.COLUMN_KEY ?? '') === 'PRI',
          foreignKey: fkByTable.get(tbl)?.get(colName),
        });
      }
    }

    const summaries: TableSummary[] = [];
    if (Array.isArray(tableRows)) {
      for (const raw of tableRows) {
        const r = raw as Record<string, unknown>;
        const name = String(r.TABLE_NAME ?? '');
        const rawType = String(r.TABLE_TYPE ?? 'BASE TABLE');
        summaries.push({
          name,
          type: rawType.includes('VIEW') ? 'view' : 'table',
          schema: 'main',
          rowCount: Number(r.TABLE_ROWS ?? 0),
          columns: colsByTable.get(name) ?? [],
        });
      }
    }

    return summaries;
  } finally {
    await conn.end();
  }
}

function normalizeCell(val: unknown): SqlCellValue {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean') return val;
  if (val instanceof Date) return val.toISOString();
  if (Buffer.isBuffer(val)) return new Uint8Array(val);
  return JSON.stringify(val);
}

export async function executeMySqlQuery(
  cfg: MySqlConnectionConfig,
  sql: string,
  maxRows = 5000,
): Promise<QueryExecutionResult> {
  const start = performance.now();
  const conn = await mysql.createConnection(toConnectionOptions(cfg));

  try {
    const [rawResult, rawFields] = await conn.query(sql);
    const durationMs = Number((performance.now() - start).toFixed(2));
    const statements: QueryStatementResult[] = [];
    let totalRowsReturned = 0;
    let totalRowsAffected = 0;

    const pushPacket = (
      packet: unknown,
      fieldsPacket: mysql.FieldPacket[] | undefined,
    ) => {
      if (Array.isArray(packet)) {
        const limited = packet.slice(0, maxRows);
        const columns =
          fieldsPacket && fieldsPacket.length > 0
            ? fieldsPacket.map((f) => f.name)
            : limited.length > 0
              ? Object.keys(limited[0] as Record<string, unknown>)
              : [];
        const rows = limited.map((rowObj) => {
          const rec = rowObj as Record<string, unknown>;
          return columns.map((col) => normalizeCell(rec[col]));
        });
        totalRowsReturned += rows.length;
        statements.push({
          statement: sql,
          columns,
          rows,
          rowsAffected: 0,
          isResultSet: true,
        });
      } else if (packet && typeof packet === 'object') {
        const header = packet as mysql.ResultSetHeader;
        const affected = Number(header.affectedRows ?? 0);
        totalRowsAffected += affected;
        statements.push({
          statement: sql,
          columns: [],
          rows: [],
          rowsAffected: affected,
          isResultSet: false,
        });
      }
    };

    if (
      Array.isArray(rawResult) &&
      rawResult.length > 0 &&
      (Array.isArray(rawResult[0]) || ('affectedRows' in (rawResult[0] as object))) &&
      Array.isArray(rawFields) &&
      Array.isArray(rawFields[0])
    ) {
      // Multi-statement result
      for (let i = 0; i < rawResult.length; i++) {
        pushPacket(rawResult[i], rawFields[i] as unknown as mysql.FieldPacket[]);
      }
    } else {
      pushPacket(rawResult, rawFields as mysql.FieldPacket[] | undefined);
    }

    const mutatedDatabase = /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|TRUNCATE)\b/i.test(sql);

    return {
      status: 'success',
      statements,
      durationMs,
      totalRowsReturned,
      totalRowsAffected,
      mutatedDatabase,
      dialectNote: `Executed against MySQL (${cfg.host}:${cfg.port}/${cfg.database || 'default'})`,
    };
  } catch (err) {
    const durationMs = Number((performance.now() - start).toFixed(2));
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: 'error',
      statements: [],
      durationMs,
      totalRowsReturned: 0,
      totalRowsAffected: 0,
      mutatedDatabase: false,
      error: {
        category: 'Execution Error',
        message: msg,
        rawMessage: msg,
        query: sql,
        line: 1,
        column: 1,
        hint: 'Verify your MySQL server is running locally and check table/column syntax.',
      },
    };
  } finally {
    await conn.end();
  }
}
