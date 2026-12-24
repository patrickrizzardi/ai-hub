import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import BoardPlan from '../../database/models/BoardPlan';
import type { LessonReviewPlan, PlanReviewResults } from '../../../shared/validation/LessonReview';
import { compilePack, leaderOf, packWithQuestions } from './aar';
import { dispatchReasonOf } from './dispatchReason';
import { BoardError } from './errors';
import { askLeader } from './leaderAsker';
import { readLessonReviewPlan } from './lessonReviews';
import { planReviewResults } from './planReviewResults';

const askOne = async (userId: number, planId: number): Promise<LessonReviewPlan> => {
  const before = await readLessonReviewPlan(userId, planId);
  const plan = await BoardPlan.findOne({
    attributes: ['id', 'approval'],
    where: { id: planId, userId },
  });
  if (before.review !== null) {
    throw new BoardError(`Plan ${planId} has its review already`, 'conflict');
  }
  if (plan?.approval === 'rejected') {
    throw new BoardError(
      `Plan ${planId} was rejected before any work, so there is nothing to review`,
      'invalid',
    );
  }
  const pack = await compilePack(userId, planId);
  if (!pack.finished) {
    throw new BoardError(
      `Plan ${planId} still has open cards, so its review waits until the last one is done or cancelled`,
      'invalid',
    );
  }
  const leader = await leaderOf(userId, planId);
  if (leader === null) {
    throw new BoardError(
      `Plan ${planId} has no live planning session to ask: none made it, or its session was deleted`,
      'invalid',
    );
  }
  await askLeader(
    userId,
    leader.sessionId,
    { id: planId, title: pack.title },
    packWithQuestions(pack),
  ).catch((error: unknown) => {
    throw new BoardError(
      `The leader was not asked: ${dispatchReasonOf(error, `Asking plan ${planId}'s leader`)}`,
      'conflict',
    );
  });
  await sequelize.query(
    `UPDATE "boardPlans" SET "aarStartedAt" = now(), "aarSkippedAt" = NULL
      WHERE "id" = :planId AND "userId" = :userId`,
    { replacements: { planId, userId }, type: QueryTypes.UPDATE },
  );
  return readLessonReviewPlan(userId, planId);
};

export const askForReviews = async (
  userId: number,
  planIds: ReadonlyArray<number>,
): Promise<PlanReviewResults> =>
  planReviewResults(userId, planIds, async (planId) => askOne(userId, planId));
