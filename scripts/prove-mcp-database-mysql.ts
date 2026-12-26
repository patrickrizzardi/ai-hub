import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import { DEFAULT_LIMITS } from '../server/modules/mcp/database/limits';
import type { QueryLimits } from '../server/modules/mcp/database/limits';
import { runDatabaseQuery } from '../server/modules/mcp/database/query';
import type { DatabaseTarget } from '../server/modules/mcp/database/target';

const needed = (name: string): string => {
  const value = Bun.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. Run: MYSQL_ADMIN_HOST=... MYSQL_ADMIN_PORT=3306 MYSQL_ADMIN_USER=root MYSQL_ADMIN_PASSWORD=... bun scripts/prove-mcp-database-mysql.ts`,
    );
  }
  return value;
};

const adminUserId = 4244;
Bun.env['HUB_ADMIN_USER_ID'] = String(adminUserId);
const host = needed('MYSQL_ADMIN_HOST');
const port = Number(needed('MYSQL_ADMIN_PORT'));
const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 10);
const database = `probe_${suffix}`;
const readerUser = `reader_${suffix}`;
const writerUser = `writer_${suffix}`;
const readerPassword = `pw${crypto.randomUUID().replaceAll('-', '')}`;
const writerPassword = `pw${crypto.randomUUID().replaceAll('-', '')}`;

const admin = await mysql.createConnection({
  host,
  port,
  user: needed('MYSQL_ADMIN_USER'),
  password: needed('MYSQL_ADMIN_PASSWORD'),
  multipleStatements: true,
});

const target = (
  username: string,
  password: string,
  overrides: Partial<DatabaseTarget> = {},
): DatabaseTarget => ({
  userId: adminUserId,
  entryName: 'shop',
  kind: 'mysql',
  host,
  port,
  name: database,
  username,
  password,
  tls: false,
  caPem: null,
  bastionServerId: null,
  ...overrides,
});

const quick = (overrides: Partial<QueryLimits> = {}): QueryLimits => ({
  ...DEFAULT_LIMITS,
  deadlineMs: 2500,
  connectTimeoutMs: 3000,
  ...overrides,
});

const rowsOf = (outcome: Awaited<ReturnType<typeof runDatabaseQuery>>): RowsAnswer => {
  assert.ok(outcome.ok, outcome.ok ? '' : `expected rows, got: ${outcome.error}`);
  return JSON.parse(outcome.text) as RowsAnswer;
};

interface RowsAnswer {
  columns: Array<string>;
  rows: Array<Array<unknown>>;
  truncated: boolean;
}

const proofs: Array<[string, () => Promise<void>]> = [
  [
    'a read returns its columns and rows, big numbers as text',
    async () => {
      const answer = rowsOf(
        await runDatabaseQuery(
          target(readerUser, readerPassword),
          'SELECT id, note, big FROM orders ORDER BY id LIMIT 2',
          quick(),
        ),
      );
      assert.deepEqual(answer.columns, ['id', 'note', 'big']);
      assert.deepEqual(answer.rows, [
        [1, 'order 1', '10000000000'],
        [2, 'order 2', '20000000000'],
      ]);
    },
  ],
  [
    'a login without write grants is refused by the database',
    async () => {
      const outcome = await runDatabaseQuery(
        target(readerUser, readerPassword),
        `INSERT INTO orders VALUES (9001, 'x', 1)`,
        quick(),
      );
      assert.equal(outcome.ok, false);
    },
  ],
  [
    'a login that may write still cannot write through the tool',
    async () => {
      const attempts = [
        `INSERT INTO orders VALUES (9001, 'x', 1)`,
        `UPDATE orders SET note = 'changed'`,
        `DELETE FROM orders`,
        `CREATE TABLE sneaky (id int)`,
        `DROP TABLE orders`,
        `ALTER TABLE orders ADD COLUMN sneaky int`,
        `TRUNCATE TABLE orders`,
        `SELECT 1; INSERT INTO orders VALUES (9002, 'x', 1)`,
        `COMMIT; INSERT INTO orders VALUES (9003, 'x', 1)`,
      ];
      for (const attempt of attempts) {
        const outcome = await runDatabaseQuery(
          target(writerUser, writerPassword),
          attempt,
          quick(),
        );
        assert.equal(outcome.ok, false, `${attempt} was not refused`);
      }
      const [rows] = await admin.query(
        `SELECT (SELECT count(*) FROM ${database}.orders) AS orders,
                (SELECT count(*) FROM ${database}.orders WHERE note = 'changed') AS changed`,
      );
      assert.deepEqual(JSON.parse(JSON.stringify(rows)), [{ orders: 5000, changed: 0 }]);
      const [shape] = await admin.query(
        `SELECT
           (SELECT count(*) FROM information_schema.tables WHERE table_schema = ? AND table_name = 'sneaky') AS sneakyTables,
           (SELECT count(*) FROM information_schema.columns WHERE table_schema = ? AND table_name = 'orders' AND column_name = 'sneaky') AS sneakyColumns`,
        [database, database],
      );
      assert.deepEqual(JSON.parse(JSON.stringify(shape)), [{ sneakyTables: 0, sneakyColumns: 0 }]);
    },
  ],
  [
    'a statement past the deadline is killed on the server even when the session lifts max_execution_time',
    async () => {
      const startedAt = performance.now();
      const outcome = await runDatabaseQuery(
        target(readerUser, readerPassword),
        `SELECT SLEEP(30) AS lifted_timeout_marker`,
        quick(),
      );
      assert.equal(outcome.ok, false);
      assert.ok(performance.now() - startedAt < 8000, 'the call was not answered at the deadline');
      await Bun.sleep(500);
      const [left] = await admin.query(
        `SELECT count(*) AS n FROM information_schema.processlist WHERE info LIKE '%lifted_timeout_marker%' AND info NOT LIKE '%processlist%'`,
      );
      assert.deepEqual(JSON.parse(JSON.stringify(left)), [{ n: 0 }]);
    },
  ],
  [
    'a result of many rows is cut at the row limit',
    async () => {
      const answer = rowsOf(
        await runDatabaseQuery(
          target(readerUser, readerPassword),
          'SELECT first.id, second.id FROM orders first CROSS JOIN orders second',
          quick(),
        ),
      );
      assert.equal(answer.rows.length, DEFAULT_LIMITS.maxRows);
      assert.equal(answer.truncated, true);
    },
  ],
  [
    'a result of big rows is cut at the byte limit, one huge value is cut',
    async () => {
      const big = rowsOf(
        await runDatabaseQuery(
          target(readerUser, readerPassword),
          `SELECT REPEAT('x', 3000) FROM orders`,
          quick(),
        ),
      );
      assert.equal(big.truncated, true);
      assert.ok(JSON.stringify(big.rows).length <= DEFAULT_LIMITS.maxBytes);
      const huge = rowsOf(
        await runDatabaseQuery(
          target(readerUser, readerPassword),
          `SELECT REPEAT('y', 5000000)`,
          quick(),
        ),
      );
      const [[cell]] = huge.rows as [[string]];
      assert.ok(cell.endsWith('[cut]'));
    },
  ],
  [
    'a wrong password is a one-line error without the password',
    async () => {
      const outcome = await runDatabaseQuery(
        target(readerUser, readerPassword, { password: 'not-the-password-123' }),
        'SELECT 1',
        quick(),
      );
      assert.ok(!outcome.ok);
      assert.ok(!outcome.error.includes('not-the-password-123'));
    },
  ],
];

await admin.query(`CREATE DATABASE \`${database}\``);
await admin.query(`CREATE USER '${readerUser}'@'%' IDENTIFIED BY '${readerPassword}'`);
await admin.query(`CREATE USER '${writerUser}'@'%' IDENTIFIED BY '${writerPassword}'`);
await admin.query(
  `CREATE TABLE \`${database}\`.orders (id int PRIMARY KEY, note varchar(100), big bigint)`,
);
await admin.query(
  `INSERT INTO \`${database}\`.orders
     SELECT a.n + b.n * 100 + c.n * 10000 + 1, CONCAT('order ', a.n + b.n * 100 + c.n * 10000 + 1),
            (a.n + b.n * 100 + c.n * 10000 + 1) * 10000000000
       FROM (SELECT 0 n UNION SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5 UNION SELECT 6 UNION SELECT 7 UNION SELECT 8 UNION SELECT 9) a
       CROSS JOIN (SELECT 0 n UNION SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5 UNION SELECT 6 UNION SELECT 7 UNION SELECT 8 UNION SELECT 9
                   UNION SELECT 10 UNION SELECT 11 UNION SELECT 12 UNION SELECT 13 UNION SELECT 14 UNION SELECT 15 UNION SELECT 16 UNION SELECT 17 UNION SELECT 18 UNION SELECT 19
                   UNION SELECT 20 UNION SELECT 21 UNION SELECT 22 UNION SELECT 23 UNION SELECT 24 UNION SELECT 25 UNION SELECT 26 UNION SELECT 27 UNION SELECT 28 UNION SELECT 29
                   UNION SELECT 30 UNION SELECT 31 UNION SELECT 32 UNION SELECT 33 UNION SELECT 34 UNION SELECT 35 UNION SELECT 36 UNION SELECT 37 UNION SELECT 38 UNION SELECT 39
                   UNION SELECT 40 UNION SELECT 41 UNION SELECT 42 UNION SELECT 43 UNION SELECT 44 UNION SELECT 45 UNION SELECT 46 UNION SELECT 47 UNION SELECT 48 UNION SELECT 49) b
       CROSS JOIN (SELECT 0 n) c
      WHERE a.n + b.n * 100 + c.n * 10000 < 5000`,
);
await admin.query(`GRANT SELECT ON \`${database}\`.* TO '${readerUser}'@'%'`);
await admin.query(`GRANT ALL ON \`${database}\`.* TO '${writerUser}'@'%'`);

const failures: Array<string> = [];
try {
  for (const [name, proof] of proofs) {
    try {
      await proof();
      console.log(`PASS ${name}`);
    } catch (error) {
      failures.push(name);
      console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
} finally {
  await admin.query(`DROP DATABASE IF EXISTS \`${database}\``);
  await admin.query(`DROP USER IF EXISTS '${readerUser}'@'%'`);
  await admin.query(`DROP USER IF EXISTS '${writerUser}'@'%'`);
  await admin.end();
}
console.log(
  failures.length === 0
    ? `All ${proofs.length} proofs passed`
    : `${failures.length} of ${proofs.length} proofs failed`,
);
process.exit(failures.length === 0 ? 0 : 1);
