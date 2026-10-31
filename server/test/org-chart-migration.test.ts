import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 35 (orgSeats, orgLines), applied to a database at 34 that holds two users' agents,
 * then rolled back and applied again. High tier (migration, and the rows authorization reads): the
 * case names the bug it catches. Run with the compose stack up: see harness.ts.
 */

const TARGET = '35-org-chart';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string, bind: Array<unknown> = []): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql, { bind });
  return result;
};

const fails = async (sql: string, bind: Array<unknown> = []): Promise<boolean> =>
  db.sequelize.query(sql, { bind }).then(
    () => false,
    () => true,
  );

let owner: number;
let stranger: number;

const agent = async (userId: number, name: string): Promise<number> => {
  const [row] = await rows(
    `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort",
       "createdAt", "updatedAt")
     VALUES ($1, $2, '', 'haiku', 'low', now(), now()) RETURNING "id"`,
    [userId, name],
  );
  return row.id as number;
};

const seat = async (userId: number, agentId: number): Promise<number> => {
  const [row] = await rows(
    `INSERT INTO "orgSeats" ("userId", "agentId") VALUES ($1, $2) RETURNING "id"`,
    [userId, agentId],
  );
  return row.id as number;
};

// A line row; true when the database refuses it.
const line = async (
  from: number,
  to: number,
  kind: string,
  { userId = owner, backBrief = false }: { userId?: number; backBrief?: boolean } = {},
): Promise<boolean> =>
  fails(
    `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind", "backBrief")
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, from, to, kind, backBrief],
  );

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  const user = async (email: string): Promise<number> => {
    const [row] = await rows(
      `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
       VALUES ($1, 'x', 'u', now(), now()) RETURNING "id"`,
      [email],
    );
    return row.id as number;
  };
  owner = await user('owner@test.local');
  stranger = await user('stranger@test.local');
  // applied once here: the migration itself takes about a tenth of a second, and the test below
  // spends its time on the rules, the rollback and the second apply
  await run(TARGET, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

// Runs the attempts at once, none depending on another, and compares for each whether the
// database refused it with what it should have done; a mismatch names the attempt.
const settle = async (
  attempts: Array<[label: string, refused: boolean, attempt: Promise<boolean>]>,
): Promise<void> => {
  const got = await Promise.all(
    attempts.map(async ([label, , attempt]) => [label, await attempt] as const),
  );
  expect(got).toEqual(attempts.map(([label, refused]) => [label, refused] as const));
};

const tablesExist = async (): Promise<boolean> => {
  const [row] = await rows(
    `SELECT to_regclass('"orgSeats"') IS NOT NULL AS s, to_regclass('"orgLines"') IS NOT NULL AS l`,
  );
  return row.s === true && row.l === true;
};

describe('migration 35', () => {
  // High tier. Bug caught: a seat holding another user's agent, two seats for one agent, a cap of
  // zero, a line to itself, a line across users, the same line twice, a second delegate parent
  // (while a second consult line in stays legal), a back brief on a consult line, an unknown kind,
  // seats and lines outliving their agent, a rollback that leaves a table behind, or an up that
  // cannot run after its down (the last up below).
  test('holds seats and lines to one user and the one-row rules, and rolls back cleanly', async () => {
    const [chief, lead, worker, theirs, capped] = await Promise.all([
      agent(owner, 'Chief'),
      agent(owner, 'Lead'),
      agent(owner, 'Worker'),
      agent(stranger, 'Theirs'),
      agent(owner, 'Capped'),
    ]);
    const insertSeat = `INSERT INTO "orgSeats" ("userId", "agentId") VALUES ($1, $2)`;
    const [chiefSeat, leadSeat, workerSeat, theirSeat] = await Promise.all([
      seat(owner, chief),
      seat(owner, lead),
      seat(owner, worker),
      seat(stranger, theirs),
      settle([
        ["another user's agent", true, fails(insertSeat, [owner, theirs])],
        [
          'a cap of zero',
          true,
          fails(`INSERT INTO "orgSeats" ("userId", "agentId", "maxRunning") VALUES ($1, $2, 0)`, [
            owner,
            capped,
          ]),
        ],
      ]),
    ]);

    await settle([
      ['a second seat for one agent', true, fails(insertSeat, [owner, chief])],
      [
        'a delegate line with a back brief',
        false,
        line(chiefSeat, leadSeat, 'delegate', { backBrief: true }),
      ],
    ]);
    await settle([
      ['a line to itself', true, line(leadSeat, leadSeat, 'consult')],
      ['a line across users', true, line(chiefSeat, theirSeat, 'delegate')],
      [
        "a line across users, as the other user's",
        true,
        line(chiefSeat, theirSeat, 'delegate', { userId: stranger }),
      ],
      ['the same line twice', true, line(chiefSeat, leadSeat, 'delegate')],
      ['a second delegate parent', true, line(workerSeat, leadSeat, 'delegate')],
      ['a consult line in beside delegate parents', false, line(workerSeat, leadSeat, 'consult')],
      ['a consult line beside its delegate line', false, line(chiefSeat, leadSeat, 'consult')],
      [
        'a back brief on a consult line',
        true,
        line(leadSeat, workerSeat, 'consult', { backBrief: true }),
      ],
      ['an unknown kind', true, line(leadSeat, workerSeat, 'report')],
    ]);

    await rows(`DELETE FROM "agents" WHERE "id" = $1`, [lead]);
    expect(
      await Promise.all([
        rows(`SELECT count(*)::int AS n FROM "orgLines"`),
        rows(`SELECT count(*)::int AS n FROM "orgSeats" WHERE "userId" = $1`, [owner]),
      ]),
    ).toEqual([[{ n: 0 }], [{ n: 2 }]]);

    await run(TARGET, 'down');
    expect(await tablesExist()).toBe(false);
    await run(TARGET, 'up');
    expect(await tablesExist()).toBe(true);
  });
});
