import * as v from 'valibot';
import { aarKinds } from './Aar';

/*
 * GET /api/v1/board/reviews (server/modules/board/planReviews.ts): the owner's plans the Lessons page
 * lists, each with where its after action review stands (Aar.ts). A plan is listed when every one of
 * its cards is done or cancelled (and it has at least one), when its review was started or answered,
 * or when a lesson links to it either way (Lesson.ts). Newest plan first. Only the owner's own plans;
 * the review's answers are on GET /plans/:id.
 */

export const PlanReviewRowSchema = v.object({
  id: v.number(),
  // every plan belongs to a project (migration 93)
  projectId: v.number(),
  title: v.string(),
  // the plan's version, so a client re-reads GET /plans/:id once it moves
  version: v.number(),
  // every card is done or cancelled, and there is at least one
  finished: v.boolean(),
  // when its last card closed: the latest status change among its cards; null while one is open
  closedAt: v.nullable(v.string()),
  // when the hub asked the plan's leader for the review; null when it never did
  aarStartedAt: v.nullable(v.string()),
  // the submitted review without its answers: clean or troubled, when, and by which agent
  aar: v.nullable(
    v.object({
      kind: v.picklist(aarKinds),
      submittedAt: v.string(),
      submittedByAgentId: v.number(),
    }),
  ),
});

export type PlanReviewRow = v.InferOutput<typeof PlanReviewRowSchema>;

export const PlanReviewsViewSchema = v.array(PlanReviewRowSchema);
