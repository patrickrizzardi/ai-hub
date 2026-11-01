import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startMigrationDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 49 (several leaders per seat) on a database at 48 that already holds two users' charts,
 * one with a delegate line and a consult line, then rolled back and applied again. High tier
 * (migration, and the keys that keep one user's line off another's seat): the case names the bugs
 * it catches. Run with the compose stack up: see harness.ts.
 */

const TARGET = '49-org-several-leaders';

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

// The constraint a statement is refused by, or null when it succeeds.
const failure = async (sql: string, bind: Array<unknown>): Promise<string | null> =>
  rows(sql, bind).then(
    () => null,
    (error: unknown) =>
      (error as { parent?: { constraint?: string } }).parent?.constraint ?? String(error),
  );

let owner: number;
let stranger: number;
const seats: Array<number> = [];
let strangerSeat: number;

const newUser = async (email: string): Promise<number> => {
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ($1, 'x', 'u', now(), now()) RETURNING "id"`,
    [email],
  );
  return user.id as number;
};

const newSeat = async (userId: number, name: string): Promise<number> => {
  const [agent] = await rows(
    `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort",
       "createdAt", "updatedAt")
     VALUES ($1, $2, '', 'haiku', 'low', now(), now()) RETURNING "id"`,
    [userId, name],
  );
  const [seat] = await rows(
    `INSERT INTO "orgSeats" ("userId", "agentId") VALUES ($1, $2) RETURNING "id"`,
    [userId, agent.id],
  );
  return seat.id as number;
};

const insertLine = async (
  userId: number,
  fromSeatId: number,
  toSeatId: number,
  kind = 'delegate',
): Promise<string | null> =>
  failure(
    `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind") VALUES ($1, $2, $3, $4)`,
    [userId, fromSeatId, toSeatId, kind],
  );

const lines = async (): Promise<Array<Array<unknown>>> =>
  (
    await rows(
      `SELECT "userId", "fromSeatId", "toSeatId", "kind", "backBrief", "closingChecklist"
       FROM "orgLines" ORDER BY "id"`,
    )
  ).map((row) => Object.values(row));

const indexes = async (): Promise<Array<string>> =>
  (
    await rows(
      `SELECT "indexname" FROM "pg_indexes" WHERE "tablename" = 'orgLines' AND "indexname" IN
         ('orgLines_one_parent', 'orgLines_toSeatId') ORDER BY "indexname"`,
    )
  ).map((row) => row.indexname as string);

const errorOf = async (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

beforeAll(async () => {
  db = await startMigrationDatabase(TARGET);
  migrations = await import('../database/migration-utils');
  owner = await newUser('owner@test.local');
  stranger = await newUser('stranger@test.local');
  for (const name of ['SoftwareLead', 'GameLead', 'Tester', 'Peer']) {
    seats.push(await newSeat(owner, name));
  }
  strangerSeat = await newSeat(stranger, 'Theirs');
  const [software, , tester, peer] = seats as [number, number, number, number];
  await rows(
    `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind", "backBrief", "closingChecklist")
     VALUES ($1, $2, $3, 'delegate', true, false), ($1, $3, $4, 'consult', false, true),
            ($1, $4, $3, 'consult', false, true)`,
    [owner, software, tester, peer],
  );
});

afterAll(async () => {
  await db.stop();
});

describe('migration 49', () => {
  // High tier (migration; authorization by key). Bug caught: the up touching an existing line; the
  // one-leader index left in place (a second leader refused) or the plain toSeatId index dropped
  // with it; the same line twice let in once the index is gone; a line under one user to another
  // user's seat; a down that drops a line or picks a leader on its own, that does not refuse with
  // the count while a seat has two leaders, or that fails on one-leader data; or an up that cannot
  // run after its down.
  test('lets a seat take a second leader, keeps the other refusals, and rolls back only when it can', async () => {
    const [software, game, tester] = seats as [number, number, number, number];
    const before = await lines();
    expect(await indexes()).toEqual(['orgLines_one_parent', 'orgLines_toSeatId']);
    expect(await insertLine(owner, game, tester)).toBe('orgLines_one_parent');

    await run(TARGET, 'up');
    expect(await lines()).toEqual(before);
    expect(await indexes()).toEqual(['orgLines_toSeatId']);
    expect(await insertLine(owner, game, tester)).toBeNull();
    expect(await insertLine(owner, game, tester)).toBe('orgLines_ends_kind_key');
    expect(await insertLine(stranger, strangerSeat, tester)).toBe('orgLines_to_fkey');
    expect(await insertLine(owner, software, strangerSeat)).toBe('orgLines_to_fkey');

    const several = await lines();
    expect(await errorOf(run(TARGET, 'down'))).toBe(
      'Cannot roll back migration 49: 1 seat has several leaders (more than one delegate line in). ' +
        'Remove the extra delegate lines first, so each seat has one leader at most, then roll back again, and only then deploy the older code.',
    );
    expect(await lines()).toEqual(several);
    expect(await indexes()).toEqual(['orgLines_toSeatId']);

    await rows(
      `DELETE FROM "orgLines" WHERE "fromSeatId" = $1 AND "toSeatId" = $2 AND "kind" = 'delegate'`,
      [game, tester],
    );
    await run(TARGET, 'down');
    expect(await lines()).toEqual(before);
    expect(await indexes()).toEqual(['orgLines_one_parent', 'orgLines_toSeatId']);
    expect(await insertLine(owner, game, tester)).toBe('orgLines_one_parent');
    await run(TARGET, 'up');
    expect(await insertLine(owner, game, tester)).toBeNull();
  });
});
