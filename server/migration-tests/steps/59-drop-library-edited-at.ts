import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 59 (drops editedAt of agents, rules and runbooks), over an agent, a rule and a runbook.
 */

const MIGRATION = '59-drop-library-edited-at';
const fixture = { agent: 0, rule: 0, runbook: 0 };

const editedColumns = async (q: Queries): Promise<number> =>
  q.count(
    `SELECT count(*)::int AS "n" FROM "information_schema"."columns" WHERE "column_name" = 'editedAt'`,
  );

const step: Step = {
  // The columns only held the time of the last edit; the one reader, the stale flag, is gone. The
  // count-reset functions stop stamping them.
  declares: {
    columns: {
      'agents.editedAt': 'nothing reads it: the stale flag it served is gone',
      'rules.editedAt': 'nothing reads it: the stale flag it served is gone',
      'runbooks.editedAt': 'nothing reads it: the stale flag it served is gone',
    },
    functions: {
      'reset_agent_token_counts()': 'stops stamping the dropped editedAt',
      'reset_token_counts()': 'stops stamping the dropped editedAt',
    },
  },
  seed: async (db) => {
    const user = await newUser(db);
    fixture.agent = await db.id(
      `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort",
         "definitionTokens", "toolsTokens", "createdAt", "updatedAt")
       VALUES ($1, 'Helper', 'You are Helper.', 'haiku', 'low', 1, 1, now(), now())`,
      [user],
    );
    fixture.rule = await db.id(
      `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "headerTokens",
         "contentTokens", "createdAt", "updatedAt")
       VALUES ($1, 'Tone', 'About tone', 'Be calm.', '{"by":"ALWAYS"}', 1, 1, now(), now())`,
      [user],
    );
    fixture.runbook = await db.id(
      `INSERT INTO "runbooks" ("userId", "name", "description", "content", "headerTokens",
         "contentTokens", "createdAt", "updatedAt")
       VALUES ($1, 'Deploy', 'How deploys go', 'The body.', 1, 1, now(), now())`,
      [user],
    );
  },

  // Bug caught: a column left behind, a row lost, or a trigger that still writes the dropped column
  // (so every edit of a definition, a rule's text or a runbook's line fails) instead of only
  // clearing the stored count that text was measured to.
  afterUp: async (db) => {
    expect(await editedColumns(db)).toBe(0);
    await db.probe(async (q) => {
      expect(
        await q.rows(
          `UPDATE "agents" SET "definition" = 'Edited.' WHERE "id" = $1 RETURNING "definitionTokens"`,
          [fixture.agent],
        ),
      ).toEqual([{ definitionTokens: null }]);
      expect(
        await q.rows(
          `UPDATE "rules" SET "content" = 'Edited.' WHERE "id" = $1 RETURNING "contentTokens"`,
          [fixture.rule],
        ),
      ).toEqual([{ contentTokens: null }]);
      expect(
        await q.rows(
          `UPDATE "runbooks" SET "description" = 'Edited.' WHERE "id" = $1 RETURNING "headerTokens"`,
          [fixture.runbook],
        ),
      ).toEqual([{ headerTokens: null }]);
    });
  },

  // Bug caught: a rollback that does not bring the columns back with each row's updatedAt, or whose
  // triggers no longer stamp them.
  afterDown: async (db) => {
    expect(await editedColumns(db)).toBe(3);
    expect(
      await db.rows(
        `SELECT bool_and("editedAt" = "updatedAt") AS "same"
         FROM (SELECT "editedAt", "updatedAt" FROM "agents"
               UNION ALL SELECT "editedAt", "updatedAt" FROM "rules"
               UNION ALL SELECT "editedAt", "updatedAt" FROM "runbooks") AS "all"`,
      ),
    ).toEqual([{ same: true }]);
    await db.probe(async (q) => {
      await q.rows(`UPDATE "rules" SET "editedAt" = '2020-01-01' WHERE "id" = $1`, [fixture.rule]);
      expect(
        await q.rows(
          `UPDATE "rules" SET "content" = 'Back.' WHERE "id" = $1
           RETURNING "editedAt" > '2020-01-02'::timestamptz AS "stamped"`,
          [fixture.rule],
        ),
      ).toEqual([{ stamped: true }]);
      await q.migrate(MIGRATION, 'up');
      expect(await editedColumns(q)).toBe(0);
    });
  },
};

export default step;
