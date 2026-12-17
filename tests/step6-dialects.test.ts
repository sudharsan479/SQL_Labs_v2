import test from 'node:test';
import assert from 'node:assert/strict';
import { transpileDialectToSqlite } from '../src/engine/sqlDialectEngine.ts';
import { SQLiteWasmAdapter } from '../src/engine/sqliteWasmAdapter.ts';
import { formatSqliteError } from '../src/engine/sqlErrorParser.ts';
import type { DatabaseWorkspaceMeta, SqlDialect } from '../src/engine/types.ts';
import { runSqlWithWorkspaceCommands } from '../src/engine/workspaceCommandRunner.ts';
import { MemoryStorageProvider } from '../src/persistence/indexedDbStorage.ts';

async function createTestRunner() {
  const storage = new MemoryStorageProvider();
  const adapter = new SQLiteWasmAdapter({ storage }, formatSqliteError);
  await adapter.init({ seedStarter: true });

  const databases: DatabaseWorkspaceMeta[] = [
    {
      id: 'default-sqlite-workspace',
      name: 'main_db',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ];

  const callbacks = {
    getDatabases: () => databases,
    getActiveDatabaseId: () => 'default-sqlite-workspace',
    createDatabaseByName: async (name: string) => ({
      id: `db-${name}`,
      name,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
    switchDatabaseByNameOrId: async () => databases[0],
    dropDatabaseByName: async () => {},
  };

  async function runDialect(sql: string, dialect: SqlDialect) {
    const { sql: runnable } = transpileDialectToSqlite(sql, dialect);
    return runSqlWithWorkspaceCommands(runnable, adapter, callbacks);
  }

  return { adapter, runDialect };
}

test('MySQL 8 scalar functions (CONCAT, IF, DATE_FORMAT, DATEDIFF, DATE_ADD, LEFT/RIGHT, SUBSTRING_INDEX, MD5, SHA2, REGEXP, math) execute accurately', async () => {
  const { adapter, runDialect } = await createTestRunner();

  const res = await runDialect(
    `
    SELECT
      CONCAT('SQL', '-', 'Labs') AS cat,
      CONCAT_WS(' | ', 'A', NULL, 'B', 'C') AS ws,
      IF(10 > 5, 'yes', 'no') AS if_res,
      DATE_FORMAT('2025-03-09 14:05:00', '%Y-%m-%d %H:%i') AS fmt_dt,
      DATEDIFF('2025-03-10', '2025-03-01') AS diff_days,
      DATE_ADD('2025-03-01', INTERVAL 7 DAY) AS plus7,
      DATE_SUB('2025-03-10', INTERVAL 1 MONTH) AS minus1m,
      TIMESTAMPDIFF(MONTH, '2025-01-01', '2025-04-01') AS ts_months,
      YEAR('2025-03-09') AS yr,
      MONTH('2025-03-09') AS mo,
      DAY('2025-03-09') AS dy,
      LEFT('MySQL8', 2) AS lf,
      RIGHT('MySQL8', 4) AS rt,
      SUBSTRING_INDEX('a.b.c.d', '.', 2) AS si,
      LOCATE('SQL', 'Hello SQL Labs') AS loc,
      POSITION('Labs' IN 'Hello SQL Labs') AS pos,
      MD5('abc') AS md5_val,
      SHA2('abc', 256) AS sha256_val,
      ('hello@example.com' REGEXP '^[a-z]+@example\\.com$') AS regex_ok,
      CEIL(4.2) AS c_val,
      FLOOR(4.9) AS f_val,
      MOD(17, 5) AS m_val,
      GREATEST(3, 9, 5) AS g_val,
      LEAST(3, 9, 5) AS l_val,
      DATABASE() AS db_name;
    `,
    'mysql',
  );

  assert.equal(res.status, 'success', res.error?.message);
  const row = res.statements[0].rows[0];
  const cols = res.statements[0].columns;
  const byName = Object.fromEntries(cols.map((c, idx) => [c, row[idx]]));

  assert.equal(byName.cat, 'SQL-Labs');
  assert.equal(byName.ws, 'A | B | C');
  assert.equal(byName.if_res, 'yes');
  assert.equal(byName.fmt_dt, '2025-03-09 14:05');
  assert.equal(byName.diff_days, 9);
  assert.equal(byName.plus7, '2025-03-08');
  assert.equal(byName.minus1m, '2025-02-10');
  assert.equal(byName.ts_months, 3);
  assert.equal(byName.yr, 2025);
  assert.equal(byName.mo, 3);
  assert.equal(byName.dy, 9);
  assert.equal(byName.lf, 'My');
  assert.equal(byName.rt, 'SQL8');
  assert.equal(byName.si, 'a.b');
  assert.equal(byName.loc, 7);
  assert.equal(byName.pos, 11);
  assert.equal(byName.md5_val, '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(
    byName.sha256_val,
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(byName.regex_ok, 1);
  assert.equal(byName.c_val, 5);
  assert.equal(byName.f_val, 4);
  assert.equal(byName.m_val, 2);
  assert.equal(byName.g_val, 9);
  assert.equal(byName.l_val, 3);
  assert.equal(byName.db_name, 'default-sqlite-workspace');

  adapter.dispose();
});

test('MySQL 8 DDL, ENGINE/CHARSET/KEY/AUTO_INCREMENT, INSERT IGNORE, ON DUPLICATE KEY UPDATE, TRUNCATE, and SHOW commands work end-to-end', async () => {
  const { adapter, runDialect } = await createTestRunner();

  const ddlAndDml = await runDialect(
    `
    SET NAMES utf8mb4;
    SET FOREIGN_KEY_CHECKS = 0;

    CREATE TABLE \`products\` (
      \`id\` INT(11) UNSIGNED NOT NULL AUTO_INCREMENT,
      \`sku\` VARCHAR(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'SKU code',
      \`status\` ENUM('active', 'archived') DEFAULT 'active',
      \`price\` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
      \`updated_at\` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uq_sku\` (\`sku\`),
      KEY \`idx_status\` (\`status\`)
    ) ENGINE=InnoDB AUTO_INCREMENT=10 DEFAULT CHARSET=utf8mb4 COMMENT='Catalog table';

    INSERT INTO \`products\` (\`id\`, \`sku\`, \`status\`, \`price\`) VALUES (1, 'PEN-01', 'active', 2.50);
    INSERT IGNORE INTO \`products\` (\`id\`, \`sku\`, \`status\`, \`price\`) VALUES (1, 'PEN-01', 'archived', 99.00);
    INSERT INTO \`products\` (\`id\`, \`sku\`, \`status\`, \`price\`)
      VALUES (1, 'PEN-01', 'active', 3.75)
      ON DUPLICATE KEY UPDATE \`price\` = VALUES(\`price\`);

    SELECT \`id\`, \`sku\`, \`price\` FROM \`products\`;
    `,
    'mysql',
  );

  assert.equal(ddlAndDml.status, 'success', ddlAndDml.error?.message);
  const selectStmt = ddlAndDml.statements.find((s) => s.isResultSet);
  assert.ok(selectStmt);
  assert.deepEqual(selectStmt.rows, [[1, 'PEN-01', 3.75]]);

  // MySQL inspection commands
  const showRes = await runDialect(
    `
    SHOW CREATE TABLE \`products\`;
    SHOW FULL COLUMNS FROM \`products\`;
    SHOW INDEX FROM \`products\`;
    SHOW VARIABLES LIKE 'version%';
    SHOW TABLE STATUS LIKE 'prod%';
    EXPLAIN \`products\`;
    `,
    'mysql',
  );
  assert.equal(showRes.status, 'success', showRes.error?.message);
  assert.equal(showRes.statements.length, 6);
  assert.match(String(showRes.statements[0].rows[0][1]), /CREATE TABLE/i);
  assert.equal(showRes.statements[1].columns[0], 'Field');
  assert.ok(showRes.statements[2].rows.some((r) => String(r[2]) === 'idx_status'));
  assert.ok(showRes.statements[3].rows.some((r) => String(r[0]) === 'version'));
  assert.equal(showRes.statements[4].rows[0][0], 'products');
  assert.equal(showRes.statements[5].columns[0], 'Field');

  // GROUP_CONCAT with ORDER BY + SEPARATOR and TRUNCATE TABLE
  const groupRes = await runDialect(
    `
    INSERT INTO \`products\` (\`sku\`, \`price\`) VALUES ('BOOK-02', 12.00);
    SELECT GROUP_CONCAT(\`sku\` ORDER BY \`sku\` SEPARATOR ' + ') AS list FROM \`products\`;
    TRUNCATE TABLE \`products\`;
    SELECT COUNT(*) AS remaining FROM \`products\`;
    `,
    'mysql',
  );
  assert.equal(groupRes.status, 'success', groupRes.error?.message);
  const resultSets = groupRes.statements.filter((s) => s.isResultSet);
  assert.equal(resultSets.length, 2);
  assert.ok(String(resultSets[0].rows[0][0]).includes(' + '));
  assert.deepEqual(resultSets[1].rows, [[0]]);

  adapter.dispose();
});

test('PostgreSQL, T-SQL, Oracle, DuckDB, and MS Access dialects execute flavor-specific commands cleanly', async () => {
  const { adapter, runDialect } = await createTestRunner();

  // PostgreSQL
  const pgRes = await runDialect(
    `
    SELECT
      salary::varchar(20) AS sal_txt,
      EXTRACT(YEAR FROM hire_date) AS yr,
      DATE_TRUNC('month', hire_date) AS mo_start,
      SPLIT_PART(email, '@', 2) AS domain
    FROM employees
    WHERE role ILIKE '%engineer%'
    LIMIT 2;
    \\dt
    `,
    'postgresql',
  );
  assert.equal(pgRes.status, 'success', pgRes.error?.message);
  assert.equal(pgRes.statements[0].rows.length, 2);
  assert.equal(typeof pgRes.statements[0].rows[0][0], 'string');
  assert.ok(pgRes.statements[1].rows.length >= 1);

  // T-SQL
  const tsqlRes = await runDialect(
    `
    SELECT TOP (2)
      [first_name],
      LEN([email]) AS len_email,
      ISNULL([role], 'None') AS emp_role,
      CONVERT(VARCHAR(20), [salary]) AS sal_str,
      DATEDIFF(day, '2024-01-01', '2024-01-11') AS diff10,
      CHARINDEX('@', [email]) AS at_pos
    FROM dbo.employees
    ORDER BY [salary] DESC
    GO
    `,
    'tsql',
  );
  assert.equal(tsqlRes.status, 'success', tsqlRes.error?.message);
  assert.equal(tsqlRes.statements[0].rows.length, 2);
  assert.equal(tsqlRes.statements[0].rows[0][4], 10);
  assert.ok(Number(tsqlRes.statements[0].rows[0][5]) > 1);

  // Oracle
  const oraRes = await runDialect(
    `
    SELECT
      NVL(NULL, 'fallback') AS nvl_v,
      NVL2('present', 'Y', 'N') AS nvl2_v,
      DECODE(2, 1, 'One', 2, 'Two', 'Other') AS dec_v,
      ADD_MONTHS('2025-01-15', 2) AS add_mo
    FROM DUAL;
    SELECT first_name FROM employees WHERE ROWNUM <= 2;
    `,
    'oracle',
  );
  assert.equal(oraRes.status, 'success', oraRes.error?.message);
  assert.deepEqual(oraRes.statements[0].rows[0], ['fallback', 'Y', 'Two', '2025-03-15']);
  assert.equal(oraRes.statements[1].rows.length, 2);

  // DuckDB SUMMARIZE
  const duckRes = await runDialect(`SUMMARIZE employees;`, 'duckdb');
  assert.equal(duckRes.status, 'success', duckRes.error?.message);
  assert.ok(duckRes.statements[0].rows.length >= 5);
  assert.equal(duckRes.statements[0].columns[0], 'column_name');

  // MS Access
  const accessRes = await runDialect(
    `
    SELECT TOP 2
      UCASE(first_name) & ' ' & LCASE(last_name) AS label,
      NZ(manager_id, 0) AS mgr,
      IIF(salary >= 90000, 'Senior', 'Junior') AS tier
    FROM employees
    WHERE hire_date >= #2015-01-01#
    ORDER BY salary DESC;
    `,
    'msaccess',
  );
  assert.equal(accessRes.status, 'success', accessRes.error?.message);
  assert.equal(accessRes.statements[0].rows.length, 2);
  assert.match(String(accessRes.statements[0].rows[0][0]), /^[A-Z]+ [a-z]+$/);

  adapter.dispose();
});

test('Built-in @variables, DECLARE, DELIMITER // stored procedures (IF/ELSE/OUT), and T-SQL EXEC execute with zero AI calls', async () => {
  const { adapter, runDialect } = await createTestRunner();

  // 1. MySQL session variables & stored procedure with DELIMITER //, IF/ELSE, IN & OUT
  const mysqlProcRes = await runDialect(
    `
    SET @min_sal = 180000;
    SELECT COUNT(*) AS high_count FROM employees WHERE salary >= @min_sal;

    DELIMITER //
    CREATE PROCEDURE classify_band(IN emp_target INT, OUT band_label VARCHAR(20))
    BEGIN
      DECLARE threshold INT DEFAULT 180000;
      IF emp_target >= threshold THEN
        SET band_label = 'Executive';
        SELECT first_name, salary FROM employees WHERE salary >= emp_target ORDER BY salary DESC;
      ELSE
        SET band_label = 'Standard';
        SELECT first_name, salary FROM employees WHERE salary < threshold ORDER BY salary DESC LIMIT 2;
      END IF;
    END //
    DELIMITER ;

    CALL classify_band(185000, @picked_band);
    SELECT @picked_band AS out_band;
    SHOW PROCEDURE STATUS;
    `,
    'mysql',
  );

  assert.equal(mysqlProcRes.status, 'success', mysqlProcRes.error?.message);
  const resultSets = mysqlProcRes.statements.filter((s) => s.isResultSet);
  assert.ok(resultSets.length >= 4);
  assert.ok(Number(resultSets[0].rows[0][0]) >= 1);
  assert.ok(resultSets[1].rows.every((r) => Number(r[1]) >= 185000));
  assert.equal(resultSets[2].rows[0][0], 'Executive');
  assert.equal(resultSets[3].rows[0][1], 'classify_band');

  // 2. T-SQL DECLARE + CREATE PROCEDURE ... AS BEGIN ... END + EXEC
  const tsqlProcRes = await runDialect(
    `
    DECLARE @dept INT = 1;
    CREATE PROCEDURE dbo.get_dept_staff @target_dept INT = 1
    AS
    BEGIN
      SELECT first_name, dept_id FROM dbo.employees WHERE dept_id = @target_dept;
    END;
    EXEC dbo.get_dept_staff @dept;
    DROP PROCEDURE classify_band;
    `,
    'tsql',
  );
  assert.equal(tsqlProcRes.status, 'success', tsqlProcRes.error?.message);
  const tsqlRs = tsqlProcRes.statements.filter((s) => s.isResultSet);
  assert.equal(tsqlRs.length, 1);
  assert.ok(tsqlRs[0].rows.every((r) => r[1] === 1));

  adapter.dispose();
});

test('Built-in DML/DDL extensions (INSERT...SET, UPDATE...JOIN, CREATE TABLE...LIKE, ALTER TABLE, SELECT INTO #tmp, QUALIFY, new UDFs) execute cleanly', async () => {
  const { adapter, runDialect } = await createTestRunner();

  // MySQL INSERT...SET, CREATE TABLE...LIKE, CREATE OR REPLACE VIEW, ALTER TABLE, UPDATE...JOIN, extra UDFs & SHOW
  const mysqlAdv = await runDialect(
    `
    CREATE TABLE dept_copy LIKE departments;
    INSERT INTO dept_copy SET dept_id = 10, dept_name = 'Platform', location = 'Remote', annual_budget = 500000;
    ALTER TABLE dept_copy ADD COLUMN active_flag BOOLEAN DEFAULT 1 AFTER dept_name;
    ALTER TABLE dept_copy MODIFY COLUMN active_flag TINYINT(1);
    ALTER TABLE dept_copy CHANGE COLUMN location region VARCHAR(50);

    UPDATE employees e
    JOIN departments d ON e.dept_id = d.dept_id
    SET e.salary = e.salary + 100
    WHERE d.dept_name = 'Engineering';

    CREATE OR REPLACE VIEW v_top_sal AS
      SELECT first_name, salary FROM employees ORDER BY salary DESC LIMIT 3;

    SELECT * FROM dept_copy;
    SELECT
      USER() AS usr,
      YEARWEEK('2025-03-09') AS yw,
      TO_DAYS('2025-03-09') AS td,
      SEC_TO_TIME(3723) AS stt,
      TIME_TO_SEC('01:02:03') AS tts,
      HEX('abc') AS hx,
      UNHEX('616263') AS uhx,
      @@version AS ver;
    SHOW WARNINGS;
    SHOW ENGINES;
    `,
    'mysql',
  );
  assert.equal(mysqlAdv.status, 'success', mysqlAdv.error?.message);
  const mysqlSets = mysqlAdv.statements.filter((s) => s.isResultSet);
  assert.equal(mysqlSets[0].columns.includes('region'), true);
  assert.equal(mysqlSets[0].columns.includes('active_flag'), true);
  assert.deepEqual(mysqlSets[0].rows[0], [10, 'Platform', 'Remote', 500000, 1]);

  const udfCols = mysqlSets[1].columns;
  const udfRow = Object.fromEntries(udfCols.map((c, idx) => [c, mysqlSets[1].rows[0][idx]]));
  assert.equal(udfRow.usr, 'sandbox_user@localhost');
  assert.equal(udfRow.yw, 202510);
  assert.equal(udfRow.td, 739684);
  assert.equal(udfRow.stt, '01:02:03');
  assert.equal(udfRow.tts, 3723);
  assert.equal(udfRow.hx, '616263');
  assert.equal(udfRow.uhx, 'abc');
  assert.match(String(udfRow.ver), /8\.0\.36/);
  assert.equal(mysqlSets[2].columns[0], 'Level');
  assert.equal(mysqlSets[3].columns[0], 'Engine');

  // T-SQL SELECT ... INTO #temp
  const tsqlTmp = await runDialect(
    `
    SELECT first_name, salary INTO #top_paid FROM employees WHERE salary >= 175000;
    SELECT COUNT(*) AS cnt FROM #top_paid;
    `,
    'tsql',
  );
  assert.equal(tsqlTmp.status, 'success', tsqlTmp.error?.message);
  assert.ok(Number(tsqlTmp.statements.find((s) => s.isResultSet)?.rows[0][0]) >= 1);

  // DuckDB QUALIFY
  const duckQualify = await runDialect(
    `
    SELECT first_name, dept_id, salary,
           ROW_NUMBER() OVER (PARTITION BY dept_id ORDER BY salary DESC) AS rn
    FROM employees
    QUALIFY rn = 1;
    `,
    'duckdb',
  );
  assert.equal(duckQualify.status, 'success', duckQualify.error?.message);
  const dqSet = duckQualify.statements.find((s) => s.isResultSet);
  assert.ok(dqSet && dqSet.rows.length >= 2);
  assert.ok(dqSet.rows.every((r) => r[3] === 1));

  adapter.dispose();
});

test('SQL compilation uses zero AI endpoints (/api/ai/convert-sql completely removed)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = process.cwd();
  assert.equal(fs.existsSync(path.join(root, 'api/ai/convert-sql.ts')), false);
  for (const rel of ['server.ts', 'src/App.tsx', 'src/components/ResultsPanel.tsx']) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal(content.includes('/api/ai/convert-sql'), false, `${rel} still references /api/ai/convert-sql`);
  }
});

