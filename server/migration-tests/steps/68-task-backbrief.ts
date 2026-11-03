import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 68 (tasks.backbrief), over a card from before it. Medium tier: the column is written by
 * the hub alone, so what matters is that existing cards read as never briefed, that the check keeps
 * anything but an object out (a reader parses it as one), and that the down takes the column away.
 * Adds a column and a check, so it declares nothing.
 */

const fixture = { user: 0, card: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.card = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`, [
      fixture.user,
    ]);
  },

  // Bug caught: a default that makes an old card read as briefed, or a check that lets a string or
  // an array in where the readers parse an object (or refuses the object they write).
  afterUp: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "tasks" WHERE "id" = $1 AND "backbrief" IS NULL`,
        [fixture.card],
      ),
    ).toBe(1);
    await db.probe(async (q) => {
      const set = async (value: string): Promise<string | null> =>
        q.refusal(`UPDATE "tasks" SET "backbrief" = $1::jsonb WHERE "id" = $2`, [
          value,
          fixture.card,
        ]);
      expect(await set('"text"')).toBe('tasks_backbrief_object');
      expect(await set('[]')).toBe('tasks_backbrief_object');
      expect(await set('{"confirmation": "x", "state": "logged"}')).toBeNull();
    });
  },

  // Bug caught: a rollback that leaves the column or its check behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'tasks' AND column_name = 'backbrief'`,
      ),
    ).toBe(0);
  },
};

export default step;
