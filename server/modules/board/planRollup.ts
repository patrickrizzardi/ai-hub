import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import type { PlanRollup, TaskStatus } from '../../../shared/validation/Board';

export const STARTED_CARD: ReadonlyArray<TaskStatus> = [
  'inProgress',
  'needsReview',
  'inReview',
  'done',
];

export interface RollupPlan {
  id: number;
  parentPlanId: number | null;
  status: TaskStatus;
}

export interface OwnCards {
  total: number;
  started: number;
  done: number;
}

const NO_CARDS: OwnCards = { total: 0, started: 0, done: 0 };

const STARTED_PLAN: ReadonlyArray<TaskStatus> = ['inProgress', 'needsReview', 'inReview'];

const stateOf = (status: TaskStatus, counts: OwnCards): PlanRollup['state'] => {
  if (status === 'parked') return 'notStarted';
  if (counts.total === 0) {
    if (status === 'done') return 'done';
    return STARTED_PLAN.includes(status) ? 'doing' : 'notStarted';
  }
  if (counts.done === counts.total) return 'done';
  return counts.started > 0 ? 'doing' : 'notStarted';
};

export const rollUpPlans = (
  plans: ReadonlyArray<RollupPlan>,
  ownCards: ReadonlyMap<number, OwnCards>,
): Map<number, PlanRollup> => {
  const byId = new Map(plans.map((plan) => [plan.id, plan]));
  const sums = new Map(plans.map((plan) => [plan.id, { ...NO_CARDS }]));
  for (const plan of plans) {
    const own = ownCards.get(plan.id) ?? NO_CARDS;
    const seen = new Set<number>();
    let current: RollupPlan | undefined = plan;
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      const sum = sums.get(current.id);
      if (sum !== undefined) {
        sum.total += own.total;
        sum.started += own.started;
        sum.done += own.done;
      }
      current = current.parentPlanId === null ? undefined : byId.get(current.parentPlanId);
    }
  }
  return new Map(
    plans.map((plan) => {
      const sum = sums.get(plan.id) ?? NO_CARDS;
      return [plan.id, { state: stateOf(plan.status, sum), cards: sum.total, cardsDone: sum.done }];
    }),
  );
};

interface CardCountRow {
  planId: number;
  total: number;
  started: number;
  done: number;
}

export const loadRollups = async (
  userId: number,
  transaction?: Transaction,
): Promise<Map<number, PlanRollup>> => {
  const inTransaction = transaction === undefined ? {} : { transaction };
  const [plans, counted] = await Promise.all([
    sequelize.query<RollupPlan>(
      `SELECT "id", "parentPlanId", "status" FROM "boardPlans" WHERE "userId" = :userId`,
      { type: QueryTypes.SELECT, ...inTransaction, replacements: { userId } },
    ),
    sequelize.query<CardCountRow>(
      `SELECT "planId",
              count(*)::int AS "total",
              (count(*) FILTER (WHERE "status" IN (:started)))::int AS "started",
              (count(*) FILTER (WHERE "status" = 'done'))::int AS "done"
         FROM "tasks"
        WHERE "userId" = :userId AND "planId" IS NOT NULL AND "status" <> 'cancelled'
        GROUP BY "planId"`,
      {
        type: QueryTypes.SELECT,
        ...inTransaction,
        replacements: { userId, started: [...STARTED_CARD] },
      },
    ),
  ]);
  return rollUpPlans(
    plans.map((plan) => ({
      id: Number(plan.id),
      parentPlanId: plan.parentPlanId === null ? null : Number(plan.parentPlanId),
      status: plan.status,
    })),
    new Map(
      counted.map((row) => [
        Number(row.planId),
        { total: row.total, started: row.started, done: row.done },
      ]),
    ),
  );
};

export const plansWithAncestors = async (
  userId: number,
  planIds: ReadonlyArray<number>,
): Promise<Array<number>> => {
  if (planIds.length === 0) return [];
  const rows = await sequelize.query<{ id: number }>(
    `WITH RECURSIVE "chain" ("id") AS (
       SELECT "id" FROM "boardPlans" WHERE "userId" = :userId AND "id" IN (:planIds)
       UNION
       SELECT p."parentPlanId" FROM "boardPlans" p JOIN "chain" c ON p."id" = c."id"
        WHERE p."userId" = :userId AND p."parentPlanId" IS NOT NULL
     )
     SELECT "id" FROM "chain" ORDER BY "id"`,
    { type: QueryTypes.SELECT, replacements: { userId, planIds: [...planIds] } },
  );
  return rows.map((row) => Number(row.id));
};

export const rollupOf = (rollups: ReadonlyMap<number, PlanRollup>, planId: number): PlanRollup => {
  const rollup = rollups.get(planId);
  if (rollup === undefined) throw new Error(`Plan ${planId} has no rollup`);
  return rollup;
};
