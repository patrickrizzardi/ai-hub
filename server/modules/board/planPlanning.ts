import { Op } from 'sequelize';
import * as v from 'valibot';
import Agent from '../../database/models/Agent';
import BoardPlan from '../../database/models/BoardPlan';
import PlanAnswer from '../../database/models/PlanAnswer';
import PlanSession from '../../database/models/PlanSession';
import { StoredHardToUndoSchema } from '../../../shared/planning/answers';
import type { PlanHardToUndo, PlanPlanningView } from '../../../shared/validation/PlanPlanning';
import { leaderOf } from './aar';
import { BoardError } from './errors';

/*
 * GET /plans/:id/planning: what the guided planning that made a plan recorded, for the Plan page to
 * show beside the plan's own record. The leader is aar.ts's leaderOf (the agent of the latest
 * planning session that made the plan). The R5 answer is the latest one any of the plan's planning
 * sessions holds, as stored: the items with the owner's approval, or an explicit none. A plan no
 * planning session made answers nulls; another user's plan answers 404 like a missing one.
 */

const hardToUndoOf = async (userId: number, planId: number): Promise<PlanHardToUndo | null> => {
  const sessions = await PlanSession.findAll({ attributes: ['id'], where: { userId, planId } });
  if (sessions.length === 0) return null;
  const answer = await PlanAnswer.findOne({
    where: {
      userId,
      questionKey: 'R5',
      planSessionId: { [Op.in]: sessions.map((session) => session.id) },
    },
    order: [
      ['answeredAt', 'DESC'],
      ['planSessionId', 'DESC'],
    ],
  });
  const stored = v.safeParse(StoredHardToUndoSchema, answer?.answer);
  if (!stored.success) return null;
  if (stored.output.none === true) return { none: true };
  return {
    items: (stored.output.items ?? []).map(({ what, kind }) => ({ what, kind })),
    approved: stored.output.approved === true,
    approvalTaskId: stored.output.taskId ?? null,
  };
};

export const findPlanPlanning = async (
  userId: number,
  planId: number,
): Promise<PlanPlanningView> => {
  if ((await BoardPlan.count({ where: { id: planId, userId } })) === 0) {
    throw new BoardError('Plan not found', 'notFound');
  }
  const [leader, hardToUndo] = await Promise.all([
    leaderOf(userId, planId),
    hardToUndoOf(userId, planId),
  ]);
  const agent =
    leader === null
      ? null
      : await Agent.findOne({ attributes: ['name'], where: { id: leader.agentId, userId } });
  return {
    leader: leader === null ? null : { agentId: leader.agentId, name: agent?.name ?? null },
    hardToUndo,
  };
};
