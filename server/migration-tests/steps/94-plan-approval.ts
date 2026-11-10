import { expect } from 'bun:test';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 94 (the owner's approval of a committed plan), over plans from before it: one queued
 * with a queued card, one done. High tier (migration; permissions: a plan coming out gated would hold
 * every card of it from starting, and a rollback over a held plan would let its cards start). A pure
 * add: what matters is that every existing plan reads as not gated, that the checks keep a pending
 * state honest, that the key ties the approval card to the plan's own user, and that the down
 * refuses while a plan is still held.
 */

const fixture = { owner: 0, other: 0, queued: 0, done: 0, card: 0, otherCard: 0 };

const MIGRATION = '94-plan-approval';

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    const project = await newProject(db, fixture.owner);
    const plan = `INSERT INTO "boardPlans" ("userId", "projectId", "title", "status")
                  VALUES ($1, $2, $3, $4)`;
    fixture.queued = await db.id(plan, [fixture.owner, project, 'Queued', 'queued']);
    fixture.done = await db.id(plan, [fixture.owner, project, 'Done', 'done']);
    fixture.card = await db.id(
      `INSERT INTO "tasks" ("userId", "title", "status", "planId") VALUES ($1, 'C', 'queued', $2)`,
      [fixture.owner, fixture.queued],
    );
    fixture.otherCard = await db.id(
      `INSERT INTO "tasks" ("userId", "title", "status") VALUES ($1, 'Theirs', 'backlog')`,
      [fixture.other],
    );
  },

  // Bug caught: a default or backfill that gates the plans that existed before (a queued plan's cards
  // refused at accept), a pending state with no card or an unknown state stored, or an approval card
  // of another user's board accepted.
  afterUp: async (db) => {
    expect(
      await db.rows(
        `SELECT "id"::int AS "id", "approval", "approvalTaskId" FROM "boardPlans"
          WHERE "id" = ANY($1) ORDER BY "id"`,
        [[fixture.queued, fixture.done]],
      ),
    ).toEqual([
      { id: fixture.queued, approval: null, approvalTaskId: null },
      { id: fixture.done, approval: null, approvalTaskId: null },
    ]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "boardPlans" SET "approval" = 'maybe' WHERE "id" = $1`, [
          fixture.queued,
        ]),
      ).toBe('boardPlans_approval_check');
      expect(
        await q.refusal(`UPDATE "boardPlans" SET "approvalTaskId" = $2 WHERE "id" = $1`, [
          fixture.queued,
          fixture.card,
        ]),
      ).toBe('boardPlans_approvalTask_check');
      expect(
        await q.refusal(
          `UPDATE "boardPlans" SET "approval" = 'pending', "approvalTaskId" = $2 WHERE "id" = $1`,
          [fixture.queued, fixture.otherCard],
        ),
      ).toBe('boardPlans_approvalTask_fkey');
      expect(
        await q.refusal(
          `UPDATE "boardPlans" SET "approval" = 'pending', "approvalTaskId" = $2 WHERE "id" = $1`,
          [fixture.queued, fixture.card],
        ),
      ).toBeNull();
    });
  },

  // Bug caught: a rollback that drops the columns while a plan awaits the owner's approval, so the
  // code before 94, which reads no hold, lets every card of that plan start unapproved. A decided
  // plan does not stop it.
  beforeDown: async (db) => {
    await db.rows(`UPDATE "boardPlans" SET "approval" = 'approved' WHERE "id" = $1`, [
      fixture.done,
    ]);
    await db.probe(async (q) => {
      await q.rows(
        `UPDATE "boardPlans" SET "approval" = 'pending', "approvalTaskId" = $2 WHERE "id" = $1`,
        [fixture.queued, fixture.card],
      );
      const refused = await q.migrate(MIGRATION, 'down').then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      expect(refused).toContain("1 board plan(s) await the owner's approval");
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM information_schema.columns
            WHERE table_name = 'boardPlans' AND column_name = 'approval'`,
        ),
      ).toBe(1);
    });
  },

  // Bug caught: a rollback that leaves either column, or the key, behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'boardPlans' AND column_name IN ('approval', 'approvalTaskId')`,
      ),
    ).toBe(0);
  },
};

export default step;
