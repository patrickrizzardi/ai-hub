import type { RouteGroup } from 'yinzerflow';
import * as v from 'valibot';
import {
  LessonBulkSchema,
  LessonRejectSchema,
  PlanIdsSchema,
} from '../../../shared/validation/LessonReview';
import type {
  LessonCardResults,
  LessonDecisionResults,
  LessonReviewsView,
  PlanReviewResults,
} from '../../../shared/validation/LessonReview';
import { askForReviews } from '../../modules/board/aarAsk';
import { skipReviews, unskipReviews } from '../../modules/board/aarSkip';
import { makeCards, rejectLessons, reopenLessons } from '../../modules/board/lessonDecisions';
import { findLessonReviews } from '../../modules/board/lessonReviews';
import type { AuthedContext } from '../hooks/auth';

export const registerLessonReviewRoutes = (api: RouteGroup): void => {
  api.get('/lesson-reviews', async (ctx: AuthedContext): Promise<LessonReviewsView> =>
    findLessonReviews(ctx.state.userId),
  );

  api.post('/lessons/cards', async (ctx: AuthedContext): Promise<LessonCardResults> =>
    makeCards(ctx.state.userId, v.parse(LessonBulkSchema, ctx.request.body).lessons),
  );

  api.post('/lessons/reject', async (ctx: AuthedContext): Promise<LessonDecisionResults> => {
    const { lessons, reason } = v.parse(LessonRejectSchema, ctx.request.body);
    return rejectLessons(ctx.state.userId, lessons, reason);
  });

  api.post('/lessons/reopen', async (ctx: AuthedContext): Promise<LessonDecisionResults> =>
    reopenLessons(ctx.state.userId, v.parse(LessonBulkSchema, ctx.request.body).lessons),
  );

  api.post('/lesson-reviews/ask', async (ctx: AuthedContext): Promise<PlanReviewResults> =>
    askForReviews(ctx.state.userId, v.parse(PlanIdsSchema, ctx.request.body).planIds),
  );

  api.post('/lesson-reviews/skip', async (ctx: AuthedContext): Promise<PlanReviewResults> =>
    skipReviews(ctx.state.userId, v.parse(PlanIdsSchema, ctx.request.body).planIds),
  );

  api.post('/lesson-reviews/unskip', async (ctx: AuthedContext): Promise<PlanReviewResults> =>
    unskipReviews(ctx.state.userId, v.parse(PlanIdsSchema, ctx.request.body).planIds),
  );
};
