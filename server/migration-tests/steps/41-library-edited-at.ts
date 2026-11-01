import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 41 (editedAt on agents, rules and runbooks, stamped by the count-reset triggers), over
 * an agent, a rule and a runbook last saved long ago.
 */

const LONG_AGO = '2020-01-01T00:00:00.000Z';

// [table, the change, whether it is a change to the text the prompt holds]. Each change gets a row
// of its own, so none sees another's edit.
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

const INSERTS: Record<string, string> = {
  agents: `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort",
             "definitionTokens", "toolsTokens", "createdAt", "updatedAt")
           VALUES ($1, $3, 'You are Helper.', 'haiku', 'low', 1, 1, $2, $2)`,
  rules: `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger",
            "headerTokens", "contentTokens", "createdAt", "updatedAt")
          VALUES ($1, $3, 'About tone', 'Be calm.', '{"by":"ALWAYS"}', 1, 1, $2, $2)`,
  runbooks: `INSERT INTO "runbooks" ("userId", "name", "description", "content",
               "headerTokens", "contentTokens", "createdAt", "updatedAt")
             VALUES ($1, $3, 'How deploys go', 'The body.', 1, 1, $2, $2)`,
};

// the row each change is made on, in the order of `changes`
let ids: Array<number> = [];

const moved = async (q: Queries, table: string, change: string, id: number): Promise<unknown> =>
  (
    await q.one(
      `UPDATE "${table}" SET ${change} WHERE "id" = $1
       RETURNING "editedAt" > $2::timestamptz AS "moved"`,
      [id, LONG_AGO],
    )
  )['moved'];

const step: Step = {
  // The count-reset functions also stamp the new editedAt columns.
  declares: {
    functions: {
      'reset_agent_token_counts()': "an agent's definition edit also stamps editedAt",
      'reset_token_counts()': "a rule's or runbook's prompt text edit also stamps editedAt",
    },
  },
  seed: async (db) => {
    const user = await newUser(db);
    ids = [];
    for (const [n, [table]] of changes.entries()) {
      ids.push(await db.id(INSERTS[table] ?? '', [user, LONG_AGO, `Item ${n}`]));
    }
  },

  // Bug caught: existing rows not backfilled from updatedAt (every old session stale at once);
  // editedAt stamped by a change outside the prompt (a model, tool or name change on an agent, a
  // rule's description or trigger, a runbook's body) or by a count write; not stamped by a change to
  // the agent's definition, a rule's name or content, or a runbook's name or description.
  afterUp: async (db) => {
    expect(
      await db.rows(
        `SELECT bool_and("editedAt" = "updatedAt") AS "same"
         FROM (SELECT "editedAt", "updatedAt" FROM "agents"
               UNION ALL SELECT "editedAt", "updatedAt" FROM "rules"
               UNION ALL SELECT "editedAt", "updatedAt" FROM "runbooks") AS "all"`,
      ),
    ).toEqual([{ same: true }]);
    await db.probe(async (q) => {
      // RETURNING shows the row as the update's triggers left it
      const stamped: Array<[string, string, unknown]> = [];
      for (const [n, [table, change]] of changes.entries()) {
        stamped.push([table, change, await moved(q, table, change, ids[n] ?? 0)]);
      }
      expect(stamped).toEqual(changes);
    });
  },

  // Bug caught: a rollback that leaves the column, or whose triggers still write the dropped column
  // (failing every update) instead of only nulling a count when its text changes.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns" WHERE "column_name" = 'editedAt'`,
      ),
    ).toBe(0);
    await db.probe(async (q) => {
      expect(
        await q.rows(
          `UPDATE "agents" SET "definition" = 'Back' WHERE "id" = $1 RETURNING "definitionTokens"`,
          [ids[0]],
        ),
      ).toEqual([{ definitionTokens: null }]);
      expect(
        await q.rows(
          `UPDATE "rules" SET "content" = 'Back' WHERE "id" = $1 RETURNING "contentTokens"`,
          [ids[3]],
        ),
      ).toEqual([{ contentTokens: null }]);
    });
  },
};

export default step;
