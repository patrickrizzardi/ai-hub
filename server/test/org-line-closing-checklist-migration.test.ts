import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 46 (orgLines.closingChecklist) on a database at 45 that already holds a chart with a
 * delegate line (back brief on) and a consult line, read through the chart's own view code, then
 * rolled back and applied again. High tier (migration): the case names the bugs it catches. Run
 * with the compose stack up: see harness.ts.
 */

const TARGET = '46-org-line-closing-checklist';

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

let owner: number;
const seats: Array<number> = [];

// A line row as every insert wrote it before this migration: no closingChecklist named.
const insertLine = async (from: number, to: number, kind: string, backBrief: boolean) => {
  await rows(
    `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind", "backBrief")
     VALUES ($1, $2, $3, $4, $5)`,
    [owner, from, to, kind, backBrief],
  );
};

const checklistColumn = async (): Promise<Array<unknown>> =>
  rows(
    `SELECT "is_nullable", "column_default" FROM "information_schema"."columns"
     WHERE "table_name" = 'orgLines' AND "column_name" = 'closingChecklist'`,
  );

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  org = await import('../modules/org/org');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ('owner@test.local', 'x', 'u', now(), now()) RETURNING "id"`,
  );
  owner = user.id as number;
  for (const name of ['Chief', 'Lead', 'Peer']) {
    const [agent] = await rows(
      `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort",
         "createdAt", "updatedAt")
       VALUES ($1, $2, '', 'haiku', 'low', now(), now()) RETURNING "id"`,
      [owner, name],
    );
    const [seat] = await rows(
      `INSERT INTO "orgSeats" ("userId", "agentId") VALUES ($1, $2) RETURNING "id"`,
      [owner, agent.id],
    );
    seats.push(seat.id as number);
  }
  const [chief, lead, peer] = seats as [number, number, number];
  await insertLine(chief, lead, 'delegate', true);
  await insertLine(lead, peer, 'consult', false);
  await run(TARGET, 'up');
  // and every later one, so the models the view code reads through match the schema
  const names = await migrations.listMigrations();
  for (const name of names.slice(names.indexOf(TARGET) + 1)) await run(name, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 46', () => {
  // High tier (migration). Bug caught: a column that is nullable or defaults to false, so a line
  // from before it (or one written by an insert that names no switch) stops asking its dispatched
  // agent for the closing checklist it was asked for until now; a stored switch the chart view does
  // not show; the migration touching a line's other fields; a rollback that leaves the column or
  // loses a line; or an up that cannot run after its down.
  test('reads every earlier line as wanting the checklist, shows the switch, and rolls back cleanly', async () => {
    expect(await checklistColumn()).toEqual([{ is_nullable: 'NO', column_default: 'true' }]);
    const [chief, , peer] = seats as [number, number, number];
    await insertLine(peer, chief, 'consult', false);
    await rows(
      `UPDATE "orgLines" SET "closingChecklist" = false WHERE "fromSeatId" = $1 AND "toSeatId" = $2`,
      [peer, chief],
    );
    const switches = async (): Promise<Array<unknown>> =>
      (await org.findChart(owner)).lines.map((line) => [
        line.kind,
        line.backBrief,
        line.closingChecklist,
      ]);
    expect(await switches()).toEqual([
      ['delegate', true, true],
      ['consult', false, true],
      ['consult', false, false],
    ]);

    await run(TARGET, 'down');
    expect(await checklistColumn()).toEqual([]);
    expect(await rows(`SELECT count(*)::int AS "n" FROM "orgLines"`)).toEqual([{ n: 3 }]);
    await run(TARGET, 'up');
    expect(await switches()).toEqual([
      ['delegate', true, true],
      ['consult', false, true],
      ['consult', false, true],
    ]);
  });
});
