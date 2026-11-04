import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 71 (drops boardPlans."budgetMinutes" and "budgetCostUsd"), over a plan that holds a
 * budget. The budget is lost on purpose and declared; the plan itself must survive.
 */

const fixture = { plan: 0 };

const budgetColumns = async (q: Queries): Promise<number> =>
  q.count(
    `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
      WHERE "table_name" = 'boardPlans' AND "column_name" IN ('budgetMinutes', 'budgetCostUsd')`,
  );

const step: Step = {
  declares: {
    columns: {
      'boardPlans.budgetMinutes': 'the plan record no longer carries a budget',
      'boardPlans.budgetCostUsd': 'the plan record no longer carries a budget',
    },
    constraints: {
      'boardPlans.boardPlans_budget_check': 'goes with the budget columns it checked',
    },
  },

  seed: async (db) => {
    const user = await newUser(db, 'planner');
    fixture.plan = await db.id(
      `INSERT INTO "boardPlans" ("userId", "title", "body", "budgetMinutes", "budgetCostUsd")
       VALUES ($1, 'Planned', 'by hand', 90, 12.5)`,
      [user],
    );
  },

  // Bug caught: a column or its check left behind, or the plan row lost or rewritten with the budget.
  afterUp: async (db) => {
    expect(await budgetColumns(db)).toBe(0);
    expect(
      await db.one(`SELECT "title", "body" FROM "boardPlans" WHERE "id" = $1`, [fixture.plan]),
    ).toEqual({ title: 'Planned', body: 'by hand' });
  },

  // Bug caught: a rollback that leaves a column out, or leaves the budget check off the columns it
  // brings back (a negative budget would then be stored).
  afterDown: async (db) => {
    expect(await budgetColumns(db)).toBe(2);
    expect(
      await db.one(`SELECT "budgetMinutes", "budgetCostUsd" FROM "boardPlans" WHERE "id" = $1`, [
        fixture.plan,
      ]),
    ).toEqual({ budgetMinutes: null, budgetCostUsd: null });
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "boardPlans" SET "budgetMinutes" = -1 WHERE "id" = $1`, [
          fixture.plan,
        ]),
      ).toBe('boardPlans_budget_check');
    });
  },
};

export default step;
