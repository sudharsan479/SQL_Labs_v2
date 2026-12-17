import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { transpileDialectToSqlite, SQL_DIALECTS } from '../src/engine/sqlDialectEngine.ts';
import { SQLiteWasmAdapter } from '../src/engine/sqliteWasmAdapter.ts';
import { MemoryStorageProvider } from '../src/persistence/indexedDbStorage.ts';
import { estimateInsertRowCount, UserRowRateLimiter } from '../src/engine/rowRateLimiter.ts';
import { buildTabWiseExportPayload, isWorkspaceExportPayload } from '../src/utils/workspaceExport.ts';
import { serializeHeadersToTsv, serializeRowToTsv } from '../src/utils/csvExport.ts';
import {
  onPremSignup,
  onPremSignin,
  onPremCreateResetCode,
  onPremResetPassword,
  onPremCreateSharedDatabase,
  onPremListSharedDatabases,
  onPremJoinSharedDatabase,
  onPremAddSharedMember,
  onPremLoadSharedDatabaseSnapshot,
  onPremPushSharedDatabaseSnapshot,
} from '../server/onpremStore.ts';

test('Step 5.1: SQL Dialect transpiler supports all 7 flavors and executes against SQLite WASM', async () => {
  assert.equal(SQL_DIALECTS.length, 7);

  const storage = new MemoryStorageProvider();
  const adapter = new SQLiteWasmAdapter({ storage });
  await adapter.init();

  // T-SQL TOP + [brackets] + ISNULL + LEN
  const tsql = transpileDialectToSqlite(
    'SELECT TOP 3 [first_name], LEN([first_name]) AS name_len, ISNULL([dept_id], 0) AS dept FROM [employees] ORDER BY [emp_id];',
    'tsql',
  );
  assert.equal(tsql.translated, true);
  const tsqlRes = await adapter.execute(tsql.sql);
  assert.equal(tsqlRes.status, 'success');
  assert.equal(tsqlRes.statements[0].rows.length, 3);

  // PostgreSQL ILIKE + ::text cast
  const pg = transpileDialectToSqlite(
    "SELECT emp_id::text AS id_str, first_name FROM employees WHERE first_name ILIKE 'a%' ORDER BY emp_id;",
    'postgresql',
  );
  assert.equal(pg.translated, true);
  const pgRes = await adapter.execute(pg.sql);
  assert.equal(pgRes.status, 'success');
  assert.ok(pgRes.statements[0].rows.length >= 1);
  assert.equal(typeof pgRes.statements[0].rows[0][0], 'string');

  // MySQL backticks + NOW()
  const mysql = transpileDialectToSqlite(
    'SELECT `dept_name`, NOW() AS ts FROM `departments` ORDER BY `dept_id` LIMIT 2;',
    'mysql',
  );
  assert.equal(mysql.translated, true);
  const mysqlRes = await adapter.execute(mysql.sql);
  assert.equal(mysqlRes.status, 'success');
  assert.equal(mysqlRes.statements[0].rows.length, 2);

  // Oracle FROM DUAL + NVL + FETCH FIRST
  const oracle = transpileDialectToSqlite(
    'SELECT NVL(NULL, 42) AS val FROM DUAL;',
    'oracle',
  );
  assert.equal(oracle.translated, true);
  const oracleRes = await adapter.execute(oracle.sql);
  assert.equal(oracleRes.status, 'success');
  assert.equal(oracleRes.statements[0].rows[0][0], 42);

  // MS Access TOP + NZ + [brackets] + string literal preservation
  const msaccess = transpileDialectToSqlite(
    "SELECT TOP 2 [first_name], NZ([dept_id], 99) AS d, 'TOP 99 NZ(' AS literal FROM [employees];",
    'msaccess',
  );
  assert.equal(msaccess.translated, true);
  const msaccessRes = await adapter.execute(msaccess.sql);
  assert.equal(msaccessRes.status, 'success');
  assert.equal(msaccessRes.statements[0].rows.length, 2);
  assert.equal(msaccessRes.statements[0].rows[0][2], 'TOP 99 NZ(');

  adapter.dispose();
});

test('Step 5.2: Per-user row rate limiter counts tuples accurately and enforces single-insert and minute limits', () => {
  assert.equal(estimateInsertRowCount('SELECT * FROM employees;'), 0);
  assert.equal(
    estimateInsertRowCount("INSERT INTO items (id, name) VALUES (1, 'a'), (2, 'b'), (3, 'c(d)');"),
    3,
  );

  const limiter = new UserRowRateLimiter({
    enabled: true,
    maxRowsPerInsert: 5,
    maxRowsPerMinute: 8,
    maxResultRows: 5000,
  });

  const now = 1_700_000_000_000;
  // Exceeds per-insert cap
  const tooBig = limiter.checkBeforeWrite(6, now);
  assert.equal(tooBig.allowed, false);
  assert.match(tooBig.reason ?? '', /5 rows per insert/);

  // Within both caps
  const ok1 = limiter.checkBeforeWrite(5, now);
  assert.equal(ok1.allowed, true);
  limiter.recordWrite(5, now);

  // 5 + 4 = 9 > 8 rows/min
  const minuteExceeded = limiter.checkBeforeWrite(4, now + 10_000);
  assert.equal(minuteExceeded.allowed, false);
  assert.match(minuteExceeded.reason ?? '', /minute quota exceeded/);

  // After 61 seconds, window clears
  const okAfterWindow = limiter.checkBeforeWrite(4, now + 61_000);
  assert.equal(okAfterWindow.allowed, true);

  // Disabling allows large write
  limiter.updateConfig({ enabled: false });
  assert.equal(limiter.checkBeforeWrite(100, now + 61_000).allowed, true);
});

test('Step 5.3: Tab-wise workspace export segregates tabs with dialect & results, and TSV helpers format headers/rows', () => {
  const payload = buildTabWiseExportPayload({
    activeDatabaseId: 'db-1',
    activeTabId: 'tab-2',
    theme: 'dark',
    dialect: 'postgresql',
    databases: [
      {
        id: 'db-1',
        name: 'analytics_db',
        createdAt: 100,
        updatedAt: 200,
        binaryBase64: 'AQID',
      },
    ],
    tabs: [
      {
        id: 'tab-2',
        databaseId: 'db-1',
        title: 'Revenue Query',
        sql: 'SELECT 1 AS rev;',
        dialect: 'tsql',
        order: 1,
        updatedAt: 200,
      },
      {
        id: 'tab-1',
        databaseId: 'db-1',
        title: 'Users Query',
        sql: 'SELECT * FROM users;',
        dialect: 'sqlite',
        order: 0,
        updatedAt: 150,
      },
    ],
    tabResults: {
      'tab-1': {
        status: 'success',
        durationMs: 2,
        totalRowsReturned: 1,
        mutatedDatabase: false,
        totalRowsAffected: 0,
        statements: [
          {
            statement: 'SELECT * FROM users;',
            columns: ['id', 'name'],
            rows: [[1, 'Ada']],
            rowsAffected: 0,
            isResultSet: true,
          },
        ],
      },
    },
  });

  assert.equal(isWorkspaceExportPayload(payload), true);
  assert.equal(payload.format, 'sqllabs-tab-export');
  assert.equal(payload.tabs.length, 2);
  assert.equal(payload.tabs[0].title, 'Users Query');
  assert.equal(payload.tabs[0].databaseName, 'analytics_db');
  assert.equal(payload.tabs[0].lastResult?.statements[0].rows[0][1], 'Ada');
  assert.equal(payload.tabs[1].dialect, 'tsql');

  assert.equal(serializeHeadersToTsv(['emp_id', 'first_name', 'salary']), 'emp_id\tfirst_name\tsalary');
  assert.equal(
    serializeRowToTsv([101, 'Ada\tLovelace', null]),
    '101\tAda Lovelace\tNULL',
  );
});

test('Step 5.4: On-premise auth, password reset, and cross-user shared databases work end-to-end', () => {
  const dataDir = path.resolve(process.cwd(), '.sqllabs-data');
  const storePath = path.join(dataDir, 'store.json');
  const hadDataDir = fs.existsSync(dataDir);
  const originalStore = fs.existsSync(storePath) ? fs.readFileSync(storePath, 'utf8') : null;

  try {
    const suffix = Date.now().toString(36);
    const emailA = `persona-${suffix}@test.local`;
    const emailB = `personb-${suffix}@test.local`;

    // Signup Person A and Person B
    const signupA = onPremSignup(emailA, 'secret123', 'Person A');
    const signupB = onPremSignup(emailB, 'secret456', 'Person B');
    assert.ok(signupA.token);
    assert.ok(signupB.token);

    // Forgot password & reset for Person A
    const { code } = onPremCreateResetCode(emailA);
    assert.equal(code.length, 6);
    onPremResetPassword(emailA, code, 'newpass789');
    const signedA = onPremSignin(emailA, 'newpass789');
    assert.equal(signedA.user.email, emailA);

    // Person A creates a shared DB and invites Person B
    const shared = onPremCreateSharedDatabase({
      ownerId: signedA.user.id,
      ownerEmail: emailA,
      name: 'team_analytics',
      binaryBase64: Buffer.from('SQLite format 3\0test').toString('base64'),
      tableCount: 2,
      memberEmails: [emailB],
    });
    assert.match(shared.shareCode, /^SLAB-[A-F0-9]{4}-[A-F0-9]{4}$/);

    // Person B sees the shared DB and can load its snapshot
    const listB = onPremListSharedDatabases(emailB);
    assert.ok(listB.some((d) => d.id === shared.id));

    const snapB = onPremLoadSharedDatabaseSnapshot(shared.id, emailB);
    assert.equal(snapB.record.name, 'team_analytics');
    assert.ok(snapB.binaryBase64.length > 0);

    // Person B pushes an updated snapshot, then is downgraded to viewer
    onPremPushSharedDatabaseSnapshot(
      shared.id,
      emailB,
      Buffer.from('SQLite format 3\0updated').toString('base64'),
      3,
    );
    onPremAddSharedMember(shared.id, emailA, emailB, 'viewer');
    assert.throws(() => {
      onPremPushSharedDatabaseSnapshot(shared.id, emailB, snapB.binaryBase64, 3);
    }, /read-only viewer access/);

    // Share code join works for Person C
    const emailC = `personc-${suffix}@test.local`;
    onPremSignup(emailC, 'secret999', 'Person C');
    const joinedC = onPremJoinSharedDatabase(shared.shareCode, emailC);
    assert.equal(joinedC.id, shared.id);
  } finally {
    if (!hadDataDir) {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } else if (originalStore !== null) {
      fs.writeFileSync(storePath, originalStore, 'utf8');
    }
  }
});
