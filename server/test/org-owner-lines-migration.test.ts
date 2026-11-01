import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 47 (orgOwnerLines) on a database at 46 that already holds two users' charts, one with a
 * delegate line and a consult line, read through the chart's own view code, then rolled back and
 * applied again. High tier (migration, and the key that keeps one user's owner line off another's
 * seat): the case names the bugs it catches. Run with the compose stack up: see harness.ts.
 */

const TARGET = '47-org-owner-lines';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');
let org: typeof import('../modules/org/org');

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
const agents: Array<number> = [];
let strangerSeat: number;

const newUser = async (email: string): Promise<number> => {
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ($1, 'x', 'u', now(), now()) RETURNING "id"`,
    [email],
  );
  return user.id as number;
};

const newSeat = async (userId: number, name: string): Promise<[number, number]> => {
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
  return [seat.id as number, agent.id as number];
};

const insertOwnerLine = async (userId: number, seatId: number): Promise<string | null> =>
  failure(`INSERT INTO "orgOwnerLines" ("userId", "seatId") VALUES ($1, $2)`, [userId, seatId]);

const tableExists = async (): Promise<boolean> =>
  (await rows(`SELECT to_regclass('"orgOwnerLines"') IS NOT NULL AS "exists"`))[0]
    .exists as boolean;

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  org = await import('../modules/org/org');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  owner = await newUser('owner@test.local');
  stranger = await newUser('stranger@test.local');
  for (const name of ['Chief', 'Lead', 'Peer']) {
    const [seat, agent] = await newSeat(owner, name);
    seats.push(seat);
    agents.push(agent);
  }
  [strangerSeat] = await newSeat(stranger, 'Theirs');
  const [chief, lead, peer] = seats as [number, number, number];
  await rows(
    `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind", "backBrief")
     VALUES ($1, $2, $3, 'delegate', true), ($1, $3, $4, 'consult', false)`,
    [owner, chief, lead, peer],
  );
  await run(TARGET, 'up');
  // and every later one, so the models the view code reads through match the schema
  const names = await migrations.listMigrations();
  for (const name of names.slice(names.indexOf(TARGET) + 1)) await run(name, 'up');
});

afterAll(async () => {
  await db.stop();
});

describe('migration 47', () => {
  // High tier (migration; authorization by key). Bug caught: the migration touching an existing
  // seat or line; an owner line accepted under one user for another user's seat (the key not
  // carrying userId); a second owner line to one seat; a seat's or agent's delete leaving its owner
  // line behind; a rollback that drops more than the new table or leaves it; or an up that cannot
  // run after its down.
  test('keeps the charts, refuses a stranger’s seat and a second line, cascades, and rolls back cleanly', async () => {
    const [chief, lead, peer] = seats as [number, number, number];
    const shape = async () => {
      const chart = await org.findChart(owner);
      return {
        seats: chart.seats.map((seat) => seat.id),
        lines: chart.lines.map((line): Array<unknown> => [
          line.fromSeatId,
          line.toSeatId,
          line.kind,
          line.backBrief,
        ]),
      };
    };
    const before: { seats: Array<number>; lines: Array<Array<unknown>> } = {
      seats: [chief, lead, peer],
      lines: [
        [chief, lead, 'delegate', true],
        [lead, peer, 'consult', false],
      ],
    };
    expect(await shape()).toEqual(before);
    expect((await org.findChart(owner)).ownerLines).toEqual([]);

    expect(await insertOwnerLine(owner, chief)).toBeNull();
    expect(await insertOwnerLine(owner, peer)).toBeNull();
    expect(await insertOwnerLine(owner, chief)).toBe('orgOwnerLines_seatId_key');
    expect(await insertOwnerLine(owner, strangerSeat)).toBe('orgOwnerLines_seat_fkey');
    expect(await insertOwnerLine(stranger, lead)).toBe('orgOwnerLines_seat_fkey');
    expect((await org.findChart(owner)).ownerLines.map((line) => line.seatId)).toEqual([
      chief,
      peer,
    ]);

    // the peer's agent deleted: its seat goes, and with it its consult line and its owner line
    await rows(`DELETE FROM "agents" WHERE "id" = $1`, [agents[2]]);
    expect((await org.findChart(owner)).ownerLines.map((line) => line.seatId)).toEqual([chief]);

    await run(TARGET, 'down');
    expect(await tableExists()).toBe(false);
    expect(await rows(`SELECT count(*)::int AS "n" FROM "orgSeats"`)).toEqual([{ n: 3 }]);
    expect(await rows(`SELECT count(*)::int AS "n" FROM "orgLines"`)).toEqual([{ n: 1 }]);
    await run(TARGET, 'up');
    expect(await tableExists()).toBe(true);
    expect(await rows(`SELECT count(*)::int AS "n" FROM "orgOwnerLines"`)).toEqual([{ n: 0 }]);
    expect(await shape()).toEqual({ seats: [chief, lead], lines: before.lines.slice(0, 1) });
  });
});
