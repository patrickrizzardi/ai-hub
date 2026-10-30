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
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 35', () => {
  // High tier. Bug caught: a seat holding another user's agent, two seats for one agent, a cap of
  // zero, a line to itself, a line across users, the same line twice, a second delegate parent
  // (while a second consult line in stays legal), a back brief on a consult line, an unknown kind,
  // seats and lines outliving their agent, a rollback that leaves a table behind, or an up that
  // cannot run after its down.
  test('holds seats and lines to one user and the one-row rules, and rolls back cleanly', async () => {
    for (let pass = 0; pass < 2; pass += 1) {
      await run(TARGET, 'up');
      const [chief, lead, worker, theirs] = [
        await agent(owner, 'Chief'),
        await agent(owner, 'Lead'),
        await agent(owner, 'Worker'),
        await agent(stranger, 'Theirs'),
      ];
      expect(
        await fails(`INSERT INTO "orgSeats" ("userId", "agentId") VALUES ($1, $2)`, [
          owner,
          theirs,
        ]),
      ).toBe(true);
      const [chiefSeat, leadSeat, workerSeat, theirSeat] = [
        await seat(owner, chief),
        await seat(owner, lead),
        await seat(owner, worker),
        await seat(stranger, theirs),
      ];
      expect(
        await fails(`INSERT INTO "orgSeats" ("userId", "agentId") VALUES ($1, $2)`, [owner, chief]),
      ).toBe(true);
      expect(
        await fails(
          `INSERT INTO "orgSeats" ("userId", "agentId", "maxRunning") VALUES ($1, $2, 0)`,
          [owner, await agent(owner, 'Capped')],
        ),
      ).toBe(true);

      expect(await line(chiefSeat, leadSeat, 'delegate', { backBrief: true })).toBe(false);
      expect(await line(leadSeat, leadSeat, 'consult')).toBe(true);
      expect(await line(chiefSeat, theirSeat, 'delegate')).toBe(true);
      expect(await line(chiefSeat, theirSeat, 'delegate', { userId: stranger })).toBe(true);
      expect(await line(chiefSeat, leadSeat, 'delegate')).toBe(true);
      expect(await line(workerSeat, leadSeat, 'delegate')).toBe(true);
      expect(await line(workerSeat, leadSeat, 'consult')).toBe(false);
      expect(await line(chiefSeat, leadSeat, 'consult')).toBe(false);
      expect(await line(leadSeat, workerSeat, 'consult', { backBrief: true })).toBe(true);
      expect(await line(leadSeat, workerSeat, 'report')).toBe(true);

      await rows(`DELETE FROM "agents" WHERE "id" = $1`, [lead]);
      expect(await rows(`SELECT count(*)::int AS n FROM "orgLines"`)).toEqual([{ n: 0 }]);
      expect(
        await rows(`SELECT count(*)::int AS n FROM "orgSeats" WHERE "userId" = $1`, [owner]),
      ).toEqual([{ n: 2 }]);

      await run(TARGET, 'down');
      expect(
        await rows(`SELECT to_regclass('"orgSeats"') AS s, to_regclass('"orgLines"') AS l`),
      ).toEqual([{ s: null, l: null }]);
      await rows(`DELETE FROM "agents"`);
    }
  }, 5_000); // two passes of migration 35 up and down with about a dozen agent creates, half a second on a quiet machine: a liveness bound, not a speed claim
});
