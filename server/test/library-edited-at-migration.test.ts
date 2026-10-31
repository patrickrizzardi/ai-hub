import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 41 (editedAt on agents, rules and runbooks, stamped by the count-reset triggers),
 * applied to a database at 40 that holds an agent, a rule and a runbook last saved long ago, then
 * rolled back and applied again. High tier (migration): the case names the bugs it catches. Run
 * with the compose stack up: see harness.ts.
 */

const TARGET = '41-library-edited-at';
const LONG_AGO = '2020-01-01T00:00:00.000Z';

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

// [table, the change, whether it is a change to the text the prompt holds]. Each change gets a row
// of its own, so the changes run at once and none sees another's edit.
const changes: Array<[string, string, boolean]> = [
  ['agents', `"definition" = "definition" || ' Edited.'`, true],
  ['agents', `"defaultModel" = 'sonnet', "tools" = '{Read}', "name" = "name" || ' renamed'`, false],
  ['agents', `"definitionTokens" = 9`, false],
  ['rules', `"name" = "name" || ' 2'`, true],
  ['rules', `"content" = 'Be calmer.'`, true],
  ['rules', `"description" = 'Not sent', "trigger" = '{"by":"GLOB","globs":["*.md"]}'`, false],
  ['rules', `"contentTokens" = 9, "headerTokens" = 9`, false],
  ['runbooks', `"name" = "name" || ' 2'`, true],
  ['runbooks', `"description" = 'A new line'`, true],
  ['runbooks', `"content" = 'A body nobody is sent.'`, false],
  ['runbooks', `"headerTokens" = 9`, false],
];

// One row of the table, saved long ago, with its counts measured; returns its id.
const seed = async (owner: number, table: string, n: number): Promise<number> => {
  const sql: Record<string, string> = {
    agents: `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort",
               "definitionTokens", "toolsTokens", "createdAt", "updatedAt")
             VALUES ($1, $3, 'You are Helper.', 'haiku', 'low', 1, 1, $2, $2) RETURNING "id"`,
    rules: `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger",
              "headerTokens", "contentTokens", "createdAt", "updatedAt")
            VALUES ($1, $3, 'About tone', 'Be calm.', '{"by":"ALWAYS"}', 1, 1, $2, $2)
            RETURNING "id"`,
    runbooks: `INSERT INTO "runbooks" ("userId", "name", "description", "content",
                 "headerTokens", "contentTokens", "createdAt", "updatedAt")
               VALUES ($1, $3, 'How deploys go', 'The body.', 1, 1, $2, $2) RETURNING "id"`,
  };
  const [row] = await rows(sql[table] ?? '', [owner, LONG_AGO, `Item ${n}`]);
  return row.id as number;
};

// the row each change is made on, in the order of `changes`
let ids: Array<number>;

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ('owner@test.local', 'x', 'u', now(), now()) RETURNING "id"`,
  );
  ids = await Promise.all(changes.map(async ([table], n) => seed(user.id as number, table, n)));
  // applied once here, over rows saved long ago; the test checks the backfill, the stamps, the
  // rollback and a second apply
  await run(TARGET, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 41', () => {
  // High tier. Bug caught: existing rows not backfilled from updatedAt (every old session stale at
  // once); editedAt stamped by a change outside the prompt (a model, tool or name change on an
  // agent, a rule's description or trigger, a runbook's body) or by a count write; not stamped by
  // a change to the agent's definition, a rule's name or content, or a runbook's name or
  // description; a rollback whose triggers still write the dropped column, failing every update; or
  // an up that cannot run after its down.
  test('backfills editedAt, stamps it on prompt-text edits only, and rolls back cleanly', async () => {
    const backfilled = await rows(
      `SELECT bool_and("editedAt" = "updatedAt") AS "same"
       FROM (SELECT "editedAt", "updatedAt" FROM "agents"
             UNION ALL SELECT "editedAt", "updatedAt" FROM "rules"
             UNION ALL SELECT "editedAt", "updatedAt" FROM "runbooks") AS "all"`,
    );
    expect(backfilled).toEqual([{ same: true }]);

    // RETURNING shows the row as the update's triggers left it
    const stamped = await Promise.all(
      changes.map(async ([table, change], n): Promise<[string, string, boolean]> => {
        const [row] = await rows(
          `UPDATE "${table}" SET ${change} WHERE "id" = $1
           RETURNING "editedAt" > $2::timestamptz AS "moved"`,
          [ids[n], LONG_AGO],
        );
        return [table, change, row.moved as boolean];
      }),
    );
    expect(stamped).toEqual(changes);

    await run(TARGET, 'down');
    expect(
      await rows(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns" WHERE "column_name" = 'editedAt'`,
      ),
    ).toEqual([{ n: 0 }]);
    // the triggers still null a count when its text changes, and write nothing else
    const [agent, rule] = await Promise.all([
      rows(
        `UPDATE "agents" SET "definition" = 'Back' WHERE "id" = $1 RETURNING "definitionTokens"`,
        [ids[0]],
      ),
      rows(`UPDATE "rules" SET "content" = 'Back' WHERE "id" = $1 RETURNING "contentTokens"`, [
        ids[3],
      ]),
    ]);
    expect([agent, rule]).toEqual([[{ definitionTokens: null }], [{ contentTokens: null }]]);

    await run(TARGET, 'up');
    const [again] = await rows(
      `UPDATE "rules" SET "content" = 'Again' WHERE "id" = $1 RETURNING "editedAt" > $2::timestamptz AS "moved"`,
      [ids[3], LONG_AGO],
    );
    expect(again).toEqual({ moved: true });
  });
});
