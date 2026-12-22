import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Db } from '../db';
import type { Step } from '../step';

const fixture = { change: 0 };

const columnCount = async (db: Db): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM information_schema.columns
      WHERE table_name = 'libraryChanges' AND column_name = 'held'`,
  );

const step: Step = {
  seed: async (db) => {
    const owner = await newUser(db, 'held owner');
    fixture.change = await db.id(
      `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "proposed", "reason")
       VALUES ($1, 'runbook', 'create', '{"name":"Deploy"}'::jsonb, 'why')`,
      [owner],
    );
  },

  afterUp: async (db) => {
    expect(await columnCount(db)).toBe(1);
    expect(
      await db.rows(`SELECT "held" FROM "libraryChanges" WHERE "id" = $1`, [fixture.change]),
    ).toEqual([{ held: false }]);
  },

  afterDown: async (db) => {
    expect(await columnCount(db)).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "libraryChanges" WHERE "id" = $1`, [
        fixture.change,
      ]),
    ).toBe(1);
  },
};

export default step;
