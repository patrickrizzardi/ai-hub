import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import { DEFAULT_LIMITS } from '../server/modules/mcp/database/limits';
import type { QueryLimits } from '../server/modules/mcp/database/limits';
import { runDatabaseQuery } from '../server/modules/mcp/database/query';
import type { DatabaseTarget } from '../server/modules/mcp/database/target';
import { errorText } from '../shared/utils/errorText';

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
const freshUser = `fresh_${suffix}`;
const readerPassword = `pw${crypto.randomUUID().replaceAll('-', '')}`;
const writerPassword = `pw${crypto.randomUUID().replaceAll('-', '')}`;
const freshPassword = `pw${crypto.randomUUID().replaceAll('-', '')}`;

const openConnection = async (
  user: string,
  password: string,
  multipleStatements = false,
): Promise<mysql.Connection> => {
  const options = { host, port, user, password, multipleStatements };
  try {
    return await mysql.createConnection(options);
  } catch (error) {
    if ((error as { code?: string }).code !== 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED') throw error;
    return mysql.createConnection({ ...options, ssl: { rejectUnauthorized: false } });
  }
};

const admin = await openConnection(
  needed('MYSQL_ADMIN_USER'),
  needed('MYSQL_ADMIN_PASSWORD'),
  true,
);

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

const ORDER_COUNT = 5000;
const DIGITS = Array.from({ length: 10 }, (_, digit) => `SELECT ${digit} AS n`).join(' UNION ');
const HUGE_CELL_LENGTH = 3_000_000;

const proofs: Array<[string, () => Promise<void>]> = [
  [
    'a login the server has not cached is read, or refused with the advice to turn TLS on, and never fetches the RSA key',
    async () => {
      const outcome = await runDatabaseQuery(target(freshUser, freshPassword), 'SELECT 1', quick());
      if (outcome.ok) return;
      assert.ok(
        outcome.error.includes('Turn TLS on for this entry'),
        `a first login failed for another reason: ${outcome.error}`,
      );
    },
  ],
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
      assert.deepEqual(JSON.parse(JSON.stringify(rows)), [{ orders: ORDER_COUNT, changed: 0 }]);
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
          `SELECT REPEAT('y', ${HUGE_CELL_LENGTH})`,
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
     SELECT numbers.id, CONCAT('order ', numbers.id), numbers.id * 10000000000
       FROM (SELECT a.n + b.n * 10 + c.n * 100 + d.n * 1000 + 1 AS id
               FROM (${DIGITS}) a CROSS JOIN (${DIGITS}) b CROSS JOIN (${DIGITS}) c
                    CROSS JOIN (${DIGITS}) d) numbers
      WHERE numbers.id <= ${ORDER_COUNT}`,
);
await admin.query(`GRANT SELECT ON \`${database}\`.* TO '${readerUser}'@'%'`);
await admin.query(`GRANT ALL ON \`${database}\`.* TO '${writerUser}'@'%'`);
await admin.query(`CREATE USER '${freshUser}'@'%' IDENTIFIED BY '${freshPassword}'`);
await admin.query(`GRANT SELECT ON \`${database}\`.* TO '${freshUser}'@'%'`);
for (const [user, password] of [
  [readerUser, readerPassword],
  [writerUser, writerPassword],
] as const) {
  await (await openConnection(user, password)).end();
}

const failures: Array<string> = [];
try {
  for (const [name, proof] of proofs) {
    try {
      await proof();
      console.log(`PASS ${name}`);
    } catch (error) {
      failures.push(name);
      console.log(`FAIL ${name}: ${errorText(error)}`);
    }
  }
} finally {
  await admin.query(`DROP DATABASE IF EXISTS \`${database}\``);
  await admin.query(`DROP USER IF EXISTS '${readerUser}'@'%'`);
  await admin.query(`DROP USER IF EXISTS '${writerUser}'@'%'`);
  await admin.query(`DROP USER IF EXISTS '${freshUser}'@'%'`);
  await admin.end();
}
console.log(
  failures.length === 0
    ? `All ${proofs.length} proofs passed`
    : `${failures.length} of ${proofs.length} proofs failed`,
);
process.exit(failures.length === 0 ? 0 : 1);
