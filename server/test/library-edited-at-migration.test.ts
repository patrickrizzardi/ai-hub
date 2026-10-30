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

let owner: number;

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
  owner = user.id as number;
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

// One row of each table, saved long ago, with its counts measured; returns their ids.
const seed = async (): Promise<Record<string, number>> => {
  const [agent] = await rows(
    `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort",
       "definitionTokens", "toolsTokens", "createdAt", "updatedAt")
     VALUES ($1, 'Helper', 'You are Helper.', 'haiku', 'low', 1, 1, $2, $2) RETURNING "id"`,
    [owner, LONG_AGO],
  );
  const [rule] = await rows(
    `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger",
       "headerTokens", "contentTokens", "createdAt", "updatedAt")
     VALUES ($1, 'Tone', 'About tone', 'Be calm.', '{"by":"ALWAYS"}', 1, 1, $2, $2) RETURNING "id"`,
    [owner, LONG_AGO],
  );
  const [runbook] = await rows(
    `INSERT INTO "runbooks" ("userId", "name", "description", "content",
       "headerTokens", "contentTokens", "createdAt", "updatedAt")
     VALUES ($1, 'Deploys', 'How deploys go', 'The body.', 1, 1, $2, $2) RETURNING "id"`,
    [owner, LONG_AGO],
  );
  return { agents: agent.id, rules: rule.id, runbooks: runbook.id };
};

// [table, the change, whether it is a change to the text the prompt holds]
const changes: Array<[string, string, boolean]> = [
  ['agents', `"definition" = 'You are Helper, edited.'`, true],
  ['agents', `"defaultModel" = 'sonnet', "tools" = '{Read}', "name" = 'Renamed'`, false],
  ['agents', `"definitionTokens" = 9`, false],
  ['rules', `"name" = 'Tone 2'`, true],
  ['rules', `"content" = 'Be calmer.'`, true],
  ['rules', `"description" = 'Not sent', "trigger" = '{"by":"GLOB","globs":["*.md"]}'`, false],
  ['rules', `"contentTokens" = 9, "headerTokens" = 9`, false],
  ['runbooks', `"name" = 'Deploys 2'`, true],
  ['runbooks', `"description" = 'A new line'`, true],
  ['runbooks', `"content" = 'A body nobody is sent.'`, false],
  ['runbooks', `"headerTokens" = 9`, false],
];

describe('migration 41', () => {
  // High tier. Bug caught: existing rows not backfilled from updatedAt (every old session stale at
  // once); editedAt stamped by a change outside the prompt (a model, tool or name change on an
  // agent, a rule's description or trigger, a runbook's body) or by a count write; not stamped by
  // a change to the agent's definition, a rule's name or content, or a runbook's name or
  // description; a rollback whose triggers still write the dropped column, failing every update; or
  // an up that cannot run after its down.
  test('backfills editedAt, stamps it on prompt-text edits only, and rolls back cleanly', async () => {
    for (let pass = 0; pass < 2; pass += 1) {
      const ids = await seed();
      await run(TARGET, 'up');
      for (const table of Object.keys(ids)) {
        expect(
          await rows(`SELECT "editedAt" = "updatedAt" AS "same" FROM "${table}" WHERE "id" = $1`, [
            ids[table],
          ]),
        ).toEqual([{ same: true }]);
      }

      const stamped: Array<[string, string, boolean]> = [];
      for (const [table, change] of changes) {
        await rows(`UPDATE "${table}" SET "editedAt" = $2 WHERE "id" = $1`, [ids[table], LONG_AGO]);
        await rows(`UPDATE "${table}" SET ${change} WHERE "id" = $1`, [ids[table]]);
        const [row] = await rows(
          `SELECT "editedAt" > $2::timestamptz AS "moved" FROM "${table}" WHERE "id" = $1`,
          [ids[table], LONG_AGO],
        );
        stamped.push([table, change, row.moved as boolean]);
      }
      expect(stamped).toEqual(changes);

      await run(TARGET, 'down');
      expect(
        await rows(
          `SELECT count(*)::int AS "n" FROM "information_schema"."columns" WHERE "column_name" = 'editedAt'`,
        ),
      ).toEqual([{ n: 0 }]);
      // the triggers still null a count when its text changes, and write nothing else
      await rows(`UPDATE "agents" SET "definition" = 'Back' WHERE "id" = $1`, [ids['agents']]);
      await rows(`UPDATE "rules" SET "content" = 'Back' WHERE "id" = $1`, [ids['rules']]);
      expect(
        await rows(
          `SELECT (SELECT "definitionTokens" FROM "agents" WHERE "id" = $1) AS "a",
                  (SELECT "contentTokens" FROM "rules" WHERE "id" = $2) AS "r"`,
          [ids['agents'], ids['rules']],
        ),
      ).toEqual([{ a: null, r: null }]);
      await rows(`DELETE FROM "agents"`);
      await rows(`DELETE FROM "rules"`);
      await rows(`DELETE FROM "runbooks"`);
    }
  });
});
