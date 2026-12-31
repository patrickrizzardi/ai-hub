import { expect } from 'bun:test';
import type { Db } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 64 (tasks.queueWhenReady), over a user with a backlog card and a queued card from before
 * it. High tier for the check that keeps the flag to backlog cards, which is what lets the hub queue
 * a flagged card without asking whether someone moved it since. Adds a column and a check only, so
 * it declares nothing.
 */

const fixture = { user: 0, backlog: 0, queued: 0 };

const hasColumn = async (db: Db): Promise<boolean> =>
  (
    await db.one(
      `SELECT count(*)::int AS "n" FROM information_schema.columns
        WHERE table_name = 'tasks' AND column_name = 'queueWhenReady'`,
    )
  )['n'] === 1;

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'planner');
    fixture.backlog = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Later')`, [
      fixture.user,
    ]);
    fixture.queued = await db.id(
      `INSERT INTO "tasks" ("userId", "title", "status") VALUES ($1, 'Now', 'queued')`,
      [fixture.user],
    );
  },

  afterUp: async function highOldCardsFlaggedQueueWhenReadyOrFlagKeptAfterLeavingBacklog(db) {
    await db.probe(async (q) => {
      expect(
        await q.rows(`SELECT "queueWhenReady" FROM "tasks" WHERE "id" IN ($1, $2)`, [
          fixture.backlog,
          fixture.queued,
        ]),
      ).toEqual([{ queueWhenReady: false }, { queueWhenReady: false }]);
      expect([
        await q.refusal(`UPDATE "tasks" SET "queueWhenReady" = true WHERE "id" = $1`, [
          fixture.backlog,
        ]),
        await q.refusal(`UPDATE "tasks" SET "queueWhenReady" = true WHERE "id" = $1`, [
          fixture.queued,
        ]),
      ]).toEqual([null, 'tasks_queueWhenReady_backlog']);
    });
  },

  afterDown: async function highRollbackLeavesColumnBehind(db) {
    expect(await hasColumn(db)).toBe(false);
  },
};

export default step;
