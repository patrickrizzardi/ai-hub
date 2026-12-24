import type { LessonReviewPlan, PlanReviewResults } from '../../../shared/validation/LessonReview';
import { publishRowUpdated } from '../library';
import { inOrder } from './bulk';

export const planReviewResults = async (
  userId: number,
  planIds: ReadonlyArray<number>,
  work: (planId: number) => Promise<LessonReviewPlan>,
): Promise<PlanReviewResults> => {
  const done = await inOrder(planIds, work);
  return {
    results: done.map(({ item, outcome }) => {
      if (!outcome.ok) return { planId: item, ok: false, error: outcome.error };
      publishRowUpdated(userId, { type: 'rowUpdated', kind: 'planReview', row: outcome.value });
      return { planId: item, ok: true, plan: outcome.value };
    }),
  };
};
