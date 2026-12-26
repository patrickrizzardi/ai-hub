import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import net from 'node:net';
import pg from 'pg';
import { DEFAULT_LIMITS } from '../modules/mcp/database/limits';
import type { QueryLimits } from '../modules/mcp/database/limits';
import { runDatabaseQuery } from '../modules/mcp/database/query';
import type { DatabaseTarget } from '../modules/mcp/database/target';

/*
 * A read on a real Postgres through the hub's own limits (modules/mcp/database). High tier
 * (untrusted input from an agent's session, a login on a database of value): what the hub refuses
 * whatever the session does. The login here is the project's Postgres admin making a scratch
 * database with a read-only role (the owner's DataGrip role, as he makes it) and a role that may
 * write, to show the hub's own layers hold where the grants do not.
 */

const adminUserId = 4242;
const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 10);
const database = `mcpdb_${suffix}`;
const readerRole = `reader_${suffix}`;
const writerRole = `writer_${suffix}`;
const readerPassword = `pw-${crypto.randomUUID()}`;
const writerPassword = `pw-${crypto.randomUUID()}`;

const adminConfig = (name: string): pg.ClientConfig => ({
  host: Bun.env['POSTGRES_HOST'] ?? '127.0.0.1',
  port: Number(Bun.env['POSTGRES_PORT'] ?? 5432),
  user: Bun.env['DB_ADMIN_USER'] ?? '',
  password: Bun.env['DB_ADMIN_PASSWORD'] ?? '',
  database: name,
});

const withAdmin = async <T>(name: string, work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client(adminConfig(name));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

const target = (
  role: string,
  password: string,
  overrides: Partial<DatabaseTarget> = {},
): DatabaseTarget => ({
  userId: adminUserId,
  entryName: 'shop',
  kind: 'postgres',
  host: Bun.env['POSTGRES_HOST'] ?? '127.0.0.1',
  port: Number(Bun.env['POSTGRES_PORT'] ?? 5432),
  name: database,
  username: role,
  password,
  tls: false,
  caPem: null,
  bastionServerId: null,
  ...overrides,
});

const reader = (overrides: Partial<DatabaseTarget> = {}): DatabaseTarget =>
  target(readerRole, readerPassword, overrides);
const writer = (): DatabaseTarget => target(writerRole, writerPassword);

const quick = (overrides: Partial<QueryLimits> = {}): QueryLimits => ({
  ...DEFAULT_LIMITS,
  deadlineMs: 2500,
  connectTimeoutMs: 2000,
  ...overrides,
});

const parsed = (outcome: Awaited<ReturnType<typeof runDatabaseQuery>>) => {
  if (!outcome.ok) throw new Error(`expected rows, got: ${outcome.error}`);
  return JSON.parse(outcome.text) as {
    columns: Array<string>;
    rows: Array<Array<unknown>>;
    rowCount: number;
    truncated: boolean;
    truncatedBecause?: string;
  };
};

const hubSessions = async (querySnippet: string): Promise<number> =>
  withAdmin(database, async (client) => {
    const found = await client.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE application_name = 'ai-hub-mcp' AND datname = $1 AND state = 'active'
          AND query LIKE $2 AND pid <> pg_backend_pid()`,
      [database, `%${querySnippet}%`],
    );
    return (found.rows[0] as { n: number }).n;
  });

let adminBefore: string | undefined = undefined;

beforeAll(async () => {
  adminBefore = Bun.env['HUB_ADMIN_USER_ID'];
  Bun.env['HUB_ADMIN_USER_ID'] = String(adminUserId);
  await withAdmin('postgres', async (client) => {
    await client.query(`CREATE DATABASE "${database}"`);
    await client.query(`CREATE ROLE "${readerRole}" LOGIN PASSWORD '${readerPassword}'`);
    await client.query(`CREATE ROLE "${writerRole}" LOGIN PASSWORD '${writerPassword}'`);
  });
  await withAdmin(database, async (client) => {
    await client.query(
      `CREATE TABLE orders (id int PRIMARY KEY, note text, total numeric(10,2), big bigint)`,
    );
    await client.query(
      `INSERT INTO orders SELECT g, 'order ' || g, g * 1.5, g::bigint * 10000000000 FROM generate_series(1, 5000) g`,
    );
    await client.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
    await client.query(
      `GRANT CONNECT ON DATABASE "${database}" TO "${readerRole}", "${writerRole}"`,
    );
    await client.query(`GRANT USAGE ON SCHEMA public TO "${readerRole}", "${writerRole}"`);
    await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO "${readerRole}"`);
    await client.query(`GRANT ALL ON ALL TABLES IN SCHEMA public TO "${writerRole}"`);
  });
});

afterAll(async () => {
  if (adminBefore === undefined) delete Bun.env['HUB_ADMIN_USER_ID'];
  else Bun.env['HUB_ADMIN_USER_ID'] = adminBefore;
  await withAdmin('postgres', async (client) => {
    await client.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await client.query(`DROP ROLE IF EXISTS "${readerRole}"`);
    await client.query(`DROP ROLE IF EXISTS "${writerRole}"`);
  });
});

describe('reads', () => {
  test('a read returns its columns and rows, with big numbers as text', async () => {
    const answer = parsed(
      await runDatabaseQuery(
        reader(),
        'SELECT id, note, total, big FROM orders ORDER BY id LIMIT 2',
        quick(),
      ),
    );
    expect(answer.columns).toEqual(['id', 'note', 'total', 'big']);
    expect(answer.rows).toEqual([
      [1, 'order 1', '1.50', '10000000000'],
      [2, 'order 2', '3.00', '20000000000'],
    ]);
    expect(answer.truncated).toBe(false);
    expect(answer.rowCount).toBe(2);
  });

  test('a trailing semicolon, EXPLAIN and SHOW work', async () => {
    expect(parsed(await runDatabaseQuery(reader(), 'SELECT 1 AS one;', quick())).rows).toEqual([
      [1],
    ]);
    expect(
      parsed(await runDatabaseQuery(reader(), 'EXPLAIN SELECT * FROM orders', quick())).rows.length,
    ).toBeGreaterThan(0);
    expect(
      parsed(await runDatabaseQuery(reader(), 'SHOW server_version', quick())).rows.length,
    ).toBe(1);
  });

  test('leaves no session behind', async () => {
    await runDatabaseQuery(reader(), 'SELECT 1', quick());
    const left = await withAdmin(database, async (client) =>
      client.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1`, [
        readerRole,
      ]),
    );
    expect((left.rows[0] as { n: number }).n).toBe(0);
  });
});

describe('writes', () => {
  test('a login without write grants is refused by the database', async () => {
    const outcome = await runDatabaseQuery(
      reader(),
      `INSERT INTO orders VALUES (9001, 'x', 1, 1)`,
      quick(),
    );
    expect(outcome.ok).toBe(false);
  });

  test('a login that may write still cannot write through the tool', async () => {
    const attempts = [
      `INSERT INTO orders VALUES (9001, 'x', 1, 1)`,
      `WITH made AS (INSERT INTO orders VALUES (9002, 'x', 1, 1) RETURNING *) SELECT * FROM made`,
      `UPDATE orders SET note = 'changed'`,
      `DELETE FROM orders`,
      `CREATE TABLE sneaky (id int)`,
      `SELECT 1; INSERT INTO orders VALUES (9003, 'x', 1, 1)`,
      `SELECT 1) ; INSERT INTO orders VALUES (9004, 'x', 1, 1) --`,
      `COMMIT; INSERT INTO orders VALUES (9005, 'x', 1, 1)`,
    ];
    for (const attempt of attempts) {
      expect((await runDatabaseQuery(writer(), attempt, quick())).ok).toBe(false);
    }
    const counts = await withAdmin(database, async (client) =>
      client.query(
        `SELECT (SELECT count(*)::int FROM orders) AS orders,
                (SELECT count(*)::int FROM orders WHERE note = 'changed') AS changed,
                to_regclass('sneaky') AS sneaky`,
      ),
    );
    expect(counts.rows[0]).toEqual({ orders: 5000, changed: 0, sneaky: null });
  });
});

describe('the 60 second deadline, at 2.5 s here', () => {
  test('stops a statement on the database even when the session lifts its own timeout', async () => {
    const startedAt = performance.now();
    const outcome = await runDatabaseQuery(
      reader(),
      `SELECT set_config('statement_timeout', '0', false), pg_sleep(30) AS lifted_timeout_marker`,
      quick(),
    );
    const tookMs = performance.now() - startedAt;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toMatch(/Stopped: the query ran past 2\.5 seconds/);
    expect(tookMs).toBeLessThan(8000);
    await Bun.sleep(300);
    expect(await hubSessions('lifted_timeout_marker')).toBe(0);
  });

  test('answers at the deadline when the host accepts the connection and never answers', async () => {
    const silent = net.createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = silent.address() as net.AddressInfo;
      const startedAt = performance.now();
      const outcome = await runDatabaseQuery(
        reader({ host: '127.0.0.1', port }),
        'SELECT 1',
        quick({ deadlineMs: 1000, connectTimeoutMs: 30_000 }),
      );
      expect(outcome.ok).toBe(false);
      expect(performance.now() - startedAt).toBeLessThan(5000);
    } finally {
      silent.close();
    }
  });
});

describe('the size limits', () => {
  test('a result of many rows is cut at the row limit, without reading the rest', async () => {
    const answer = parsed(
      await runDatabaseQuery(
        reader(),
        'SELECT first.id, second.id FROM orders first CROSS JOIN orders second',
        quick(),
      ),
    );
    expect(answer.rows.length).toBe(DEFAULT_LIMITS.maxRows);
    expect(answer.truncated).toBe(true);
    expect(answer.truncatedBecause).toContain('more than 500 rows');
  });

  test('a result of big rows is cut at the byte limit', async () => {
    const answer = parsed(
      await runDatabaseQuery(
        reader(),
        `SELECT repeat('x', 3000) FROM generate_series(1, 2000)`,
        quick(),
      ),
    );
    expect(answer.truncated).toBe(true);
    expect(answer.truncatedBecause).toContain('bytes');
    expect(answer.rows.length).toBeLessThan(100);
    expect(JSON.stringify(answer.rows).length).toBeLessThanOrEqual(DEFAULT_LIMITS.maxBytes);
  });

  test('one huge value is cut, not sent whole', async () => {
    const answer = parsed(await runDatabaseQuery(reader(), `SELECT repeat('y', 5000000)`, quick()));
    const [[cell]] = answer.rows as [[string]];
    expect(cell.length).toBeLessThan(DEFAULT_LIMITS.maxCellChars + 20);
    expect(cell.endsWith('[cut]')).toBe(true);
  });
});

describe('failures', () => {
  test('a wrong password is a one-line error that does not hold the password', async () => {
    const outcome = await runDatabaseQuery(
      reader({ password: 'not-the-password-123' }),
      'SELECT 1',
      quick(),
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error).not.toContain('not-the-password-123');
      expect(outcome.error).not.toContain(readerPassword);
    }
  });

  test('a host that does not exist answers with a reason and does not throw', async () => {
    const outcome = await runDatabaseQuery(
      reader({ host: 'no-such-host.invalid' }),
      'SELECT 1',
      quick(),
    );
    expect(outcome.ok).toBe(false);
  });

  test('an SQL error is shown to the agent', async () => {
    const outcome = await runDatabaseQuery(reader(), 'SELECT * FROM no_such_table', quick());
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toContain('no_such_table');
  });
});
