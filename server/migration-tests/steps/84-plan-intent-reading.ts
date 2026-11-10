import { expect } from 'bun:test';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 84 (the planner's reading of a plan's intent), over a plan from before it. High tier
 * (migration). A pure add: what matters is that an old plan reads as having no reading, and that
 * the check keeps the stored reading a JSON object.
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

  // Bug caught: a default that gives an old plan an empty reading (the Plan page would show "nothing
  // unclear" for a plan nobody read) or a check that lets a bare string in as the stored reading.
  afterUp: async (db) => {
    expect(
      await db.rows(`SELECT "intentReading" FROM "boardPlans" WHERE "id" = $1`, [fixture.plan]),
    ).toEqual([{ intentReading: null }]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "boardPlans" SET "intentReading" = '"text"' WHERE "id" = $1`, [
          fixture.plan,
        ]),
      ).toBe('boardPlans_intentReading_check');
      expect(
        await q.refusal(
          `UPDATE "boardPlans" SET "intentReading" = '{"reading":"r","unsure":[],"writtenAt":"t"}' WHERE "id" = $1`,
          [fixture.plan],
        ),
      ).toBeNull();
    });
  },

  // Bug caught: a rollback that leaves the column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'boardPlans' AND column_name = 'intentReading'`,
      ),
    ).toBe(0);
  },
};

export default step;
