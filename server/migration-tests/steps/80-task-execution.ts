import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 80 (tasks.baseCommit and tasks.claims), over a card from before it. Medium tier: a pure
 * add the hub alone writes, so what matters is that an old card reads as never stamped and never
 * finished with claims, and that the checks keep a short sha and a non-array out where the readers
 * expect a full sha and an array.
 */

const fixture = { card: 0 };
const SHA = 'a'.repeat(40);

const set = async (q: Queries, column: string, value: string): Promise<string | null> =>
  q.refusal(`UPDATE "tasks" SET "${column}" = $1 WHERE "id" = $2`, [value, fixture.card]);

const step: Step = {
  seed: async (db) => {
    fixture.card = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`, [
      await newUser(db, 'owner'),
    ]);
  },

  // Bug caught: a default that makes an old card read as stamped or as finished with claims; a
  // check that lets a short sha, an object or a string in where the readers parse a full sha and
  // an array.
  afterUp: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "tasks"
          WHERE "id" = $1 AND "baseCommit" IS NULL AND "claims" IS NULL`,
        [fixture.card],
      ),
    ).toBe(1);
    await db.probe(async (q) => {
      expect(await set(q, 'baseCommit', 'abc123')).toBe('tasks_baseCommit_sha');
      expect(await set(q, 'baseCommit', SHA)).toBeNull();
      expect(await set(q, 'claims', '{"criterion": "x"}')).toBe('tasks_claims_array');
      expect(await set(q, 'claims', '"text"')).toBe('tasks_claims_array');
      expect(await set(q, 'claims', '[{"criterion": "x", "evidence": "y"}]')).toBeNull();
    });
  },

  // Bug caught: a rollback that leaves either column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'tasks' AND column_name IN ('baseCommit', 'claims')`,
      ),
    ).toBe(0);
  },
};

export default step;
