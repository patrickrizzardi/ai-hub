import { expect } from 'bun:test';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 83 (a plan's after action review), over a plan from before it. High tier (migration). A
 * pure add: what matters is that an old plan reads as not reviewed, and that the check keeps the
 * stored review a JSON object.
 */

const fixture = { user: 0, plan: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.plan = await db.id(
      `INSERT INTO "boardPlans" ("userId", "projectId", "title") VALUES ($1, $2, 'P')`,
      [fixture.user, await newProject(db, fixture.user)],
    );
  },

  // Bug caught: a default that makes an old plan look reviewed (the wake would never fire for it) or
  // a check that lets a bare string in as the stored review.
  afterUp: async (db) => {
    expect(
      await db.rows(`SELECT "aarStartedAt", "aar" FROM "boardPlans" WHERE "id" = $1`, [
        fixture.plan,
      ]),
    ).toEqual([{ aarStartedAt: null, aar: null }]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "boardPlans" SET "aar" = '"text"' WHERE "id" = $1`, [fixture.plan]),
      ).toBe('boardPlans_aar_check');
      expect(
        await q.refusal(`UPDATE "boardPlans" SET "aar" = '{"kind":"clean"}' WHERE "id" = $1`, [
          fixture.plan,
        ]),
      ).toBeNull();
    });
  },

  // Bug caught: a rollback that leaves a column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'boardPlans' AND column_name IN ('aar', 'aarStartedAt')`,
      ),
    ).toBe(0);
  },
};

export default step;
