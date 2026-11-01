import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 22 (the drop of migration 20's vector columns, trigger and function), over a RELEVANCE
 * rule with a stored vector.
 */

export const VECTOR_COLUMNS = ['embedding', 'embeddingModel'];

export const vectorColumns = async (q: Queries): Promise<Array<unknown>> =>
  (
    await q.rows(
      `SELECT "column_name" FROM "information_schema"."columns"
       WHERE "table_name" = 'rules' AND "column_name" = ANY($1) ORDER BY "column_name"`,
      [VECTOR_COLUMNS],
    )
  ).map((row) => row['column_name']);

// migration 20's trigger and its function, counted together
const triggerCount = async (q: Queries): Promise<number> =>
  (
    await q.rows(
      `SELECT count(*)::int AS "n" FROM "pg_trigger" WHERE "tgname" = 'rules_reset_embedding'
       UNION ALL SELECT count(*)::int FROM "pg_proc" WHERE "proname" = 'reset_rule_embedding'`,
    )
  ).reduce((sum, row) => sum + Number(row['n']), 0);

let rule = 0;

const step: Step = {
  // The vector matching this drops was replaced by the Haiku picker; nothing reads the vectors.
  declares: {
    columns: {
      'rules.embedding': 'vector matching is gone; the picker reads no vector',
      'rules.embeddingModel': 'vector matching is gone; the picker reads no vector',
    },
    triggers: { 'rules.rules_reset_embedding': 'cleared the vector columns this drops' },
    functions: { 'reset_rule_embedding()': "the trigger's function, dropped with it" },
  },
  seed: async (db) => {
    const user = await newUser(db);
    rule = await db.id(
      `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt",
         "updatedAt", "embedding", "embeddingModel")
       VALUES ($1, 'relevant', 'd', 'c', '{"by":"RELEVANCE"}', now(), now(), '\\x00010203',
         'recipe-1')`,
      [user],
    );
    expect(await vectorColumns(db)).toEqual(VECTOR_COLUMNS);
  },

  // Bug caught: the drop losing a rule with its vector columns, leaving the trigger or its function
  // behind (every rule edit would then fail on columns that are gone), or failing on a database
  // where it already ran.
  afterUp: async (db) => {
    expect(await vectorColumns(db)).toEqual([]);
    expect(await triggerCount(db)).toBe(0);
    expect(await db.rows(`SELECT "name" FROM "rules" WHERE "id" = $1`, [rule])).toEqual([
      { name: 'relevant' },
    ]);
    await db.probe(async (q) => {
      await q.rows(`UPDATE "rules" SET "content" = 'c2' WHERE "id" = $1`, [rule]);
      await q.migrate('22-drop-rule-embeddings', 'up');
    });
  },

  // Bug caught: a down that does not restore what migration 20's own down drops, so rolling back
  // past 20 fails, or restores a trigger that no longer clears a stale vector.
  afterDown: async (db) => {
    expect(await vectorColumns(db)).toEqual(VECTOR_COLUMNS);
    expect(await triggerCount(db)).toBe(2);
    await db.probe(async (q) => {
      await q.rows(`UPDATE "rules" SET "embeddingModel" = 'r' WHERE "id" = $1`, [rule]);
      await q.rows(`UPDATE "rules" SET "content" = 'c3' WHERE "id" = $1`, [rule]);
      expect(await q.rows(`SELECT "embeddingModel" FROM "rules" WHERE "id" = $1`, [rule])).toEqual([
        { embeddingModel: null },
      ]);
    });
  },
};

export default step;
