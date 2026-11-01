import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 18 (a rule's contentTokens counts its name heading too), over a measured rule and
 * runbook.
 */

const ids = { rule: 0, runbook: 0 };

const counts = async (q: Queries, table: 'rules' | 'runbooks'): Promise<unknown> =>
  q.one(`SELECT "headerTokens", "contentTokens" FROM "${table}" WHERE "id" = $1`, [
    table === 'rules' ? ids.rule : ids.runbook,
  ]);

// Gives the rule and the runbook counts again, as the worker would.
const measureBoth = async (q: Queries): Promise<void> => {
  await q.rows(`UPDATE "rules" SET "headerTokens" = 5, "contentTokens" = 50 WHERE "id" = $1`, [
    ids.rule,
  ]);
  await q.rows(`UPDATE "runbooks" SET "headerTokens" = 5, "contentTokens" = 50 WHERE "id" = $1`, [
    ids.runbook,
  ]);
};

const rename = async (q: Queries, table: 'rules' | 'runbooks', name: string): Promise<void> => {
  await q.rows(`UPDATE "${table}" SET "name" = $1 WHERE "id" = $2`, [
    name,
    table === 'rules' ? ids.rule : ids.runbook,
  ]);
};

const step: Step = {
  // The up nulls every rule's count (measured on the content alone) for the worker to measure again,
  // and makes the reset trigger's function also null it on a rename.
  declares: {
    columns: { 'rules.contentTokens': "every rule's count is nulled, to be measured again" },
    functions: { 'reset_token_counts()': 'a rule rename also nulls its contentTokens' },
  },
  seed: async (db) => {
    const user = await newUser(db);
    ids.rule = await db.id(
      `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
       VALUES ($1, 'r', 'd', 'c', '{"by":"ALWAYS"}', now(), now())`,
      [user],
    );
    ids.runbook = await db.id(
      `INSERT INTO "runbooks" ("userId", "name", "description", "content", "createdAt", "updatedAt")
       VALUES ($1, 'b', 'd', 'c', now(), now())`,
      [user],
    );
    await measureBoth(db);
  },

  afterUp: async (db) => {
    // Bug caught: rule counts measured on the content alone surviving the migration, so they never
    // describe the text sent (the worker only measures nulls), or runbook counts thrown away for no
    // reason.
    expect(await counts(db, 'rules')).toEqual({ headerTokens: 5, contentTokens: null });
    expect(await counts(db, 'runbooks')).toEqual({ headerTokens: 5, contentTokens: 50 });

    // Bug caught: a renamed rule keeping the content count of its old name, or a renamed runbook
    // losing a body count its name is not part of.
    await db.probe(async (q) => {
      await measureBoth(q);
      await rename(q, 'rules', 'r2');
      await rename(q, 'runbooks', 'b2');
      expect(await counts(q, 'rules')).toEqual({ headerTokens: null, contentTokens: null });
      expect(await counts(q, 'runbooks')).toEqual({ headerTokens: null, contentTokens: 50 });
    });
  },

  // Bug caught: a down migration that fails or leaves the new trigger behind.
  afterDown: async (db) => {
    await db.probe(async (q) => {
      await measureBoth(q);
      await rename(q, 'rules', 'r3');
      expect(await counts(q, 'rules')).toEqual({ headerTokens: null, contentTokens: 50 });
    });
  },
};

export default step;
