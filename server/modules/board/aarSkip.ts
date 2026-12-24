import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { LessonReviewPlan, PlanReviewResults } from '../../../shared/validation/LessonReview';
import { BoardError } from './errors';
import { readLessonReviewPlan } from './lessonReviews';
import { planReviewResults } from './planReviewResults';

const setSkipped = async (
  userId: number,
  planId: number,
  skipped: boolean,
): Promise<LessonReviewPlan> => {
  const before = await readLessonReviewPlan(userId, planId);
  if (skipped && before.review !== null) {
    throw new BoardError(`Plan ${planId} has its review, so there is nothing to skip`, 'conflict');
  }
  if (skipped === (before.plan.skippedAt !== null)) return before;
  await sequelize.query(
    `UPDATE "boardPlans" SET "aarSkippedAt" = ${skipped ? 'now()' : 'NULL'}
      WHERE "id" = :planId AND "userId" = :userId`,
    { replacements: { planId, userId }, type: QueryTypes.UPDATE },
  );
  return readLessonReviewPlan(userId, planId);
};

export const skipReviews = async (
  userId: number,
  planIds: ReadonlyArray<number>,
): Promise<PlanReviewResults> =>
  planReviewResults(userId, planIds, async (planId) => setSkipped(userId, planId, true));

export const unskipReviews = async (
  userId: number,
  planIds: ReadonlyArray<number>,
): Promise<PlanReviewResults> =>
  planReviewResults(userId, planIds, async (planId) => setSkipped(userId, planId, false));
