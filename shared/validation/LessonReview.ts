import * as v from 'valibot';
import { aarItemKinds, aarKinds } from './Aar';
import { LessonViewSchema } from './Lesson';
import { PlanReviewRowSchema } from './PlanReview';

/*
 * The Lessons page's server side (modules/board/lessonReviews.ts, lessonDecisions.ts, aarAsk.ts):
 * each plan's lessons read under the review item each answers, plans grouped by what the owner does
 * with them, and the decisions the owner makes in bulk. Owner only; every route acts as the signed-in
 * user, and another user's lesson or plan answers as not found (per item in a bulk).
 *
 * Routes, under /api/v1:
 *   GET  /lesson-reviews         LessonReviewsView
 *   POST /lessons/cards          LessonBulkSchema          -> LessonCardResults
 *   POST /lessons/reject         LessonRejectSchema        -> LessonDecisionResults
 *   POST /lessons/reopen         LessonBulkSchema          -> LessonDecisionResults
 *   POST /lesson-reviews/ask     PlanIdsSchema             -> PlanReviewResults
 *   POST /lesson-reviews/skip    PlanIdsSchema             -> PlanReviewResults
 *   POST /lesson-reviews/unskip  PlanIdsSchema             -> PlanReviewResults
 * A well-formed bulk always answers 200 with one result per item, in request order, so a partial
 * failure names each item that failed (`ok: false`, `error` its reason, `current` the fresh lesson
 * when the failure was a stale version or a status that cannot take the move, else null). Each item
 * is its own transaction: one failing never undoes another. A malformed body (an empty list, more
 * than BULK_MAX items, a repeated id, no reason) is a 400 for the whole call. One item is a
 * one-element list; the page has no single-item routes.
 * Every ok result carries the row whole, for the client to swap into its state with no refetch. Rows
 * also reach the owner's other clients as rowUpdated: `lesson` (LessonView) for each lesson written,
 * `task` for each card made, and `planReview` (LessonReviewPlan) when an ask, skip or unskip changed
 * a plan's review state. The client reloads GET /lesson-reviews on page load and after every
 * reconnect.
 *
 * Groups (GET /lesson-reviews): each plan is in exactly one, the first that fits:
 *   toDecide              it has a lesson with `toDecide` true
 *   reviewStuck           state stuck
 *   reviewBeingWritten    state beingWritten
 *   closedNeverReviewed   state neverReviewed (finished and never asked, or skipped)
 *   allDecided            anything else: reviewed, or still running with nothing to decide
 * Within a group, newest plan first. A stuck plan that has lessons to decide is in toDecide, with its
 * `state` still stuck so the page can offer ask again and skip there.
 *
 * Review state (`plan.state`), computed when the page is read and never by a timer:
 *   reviewed       the leader's review is stored
 *   neverReviewed  finished, no stored review, and skipped (`skippedAt` set) or never asked
 *   stuck          asked (aarStartedAt), no stored review, not skipped, and the ask is
 *                  AAR_STUCK_AFTER_MS old or older
 *   beingWritten   the same, asked less than AAR_STUCK_AFTER_MS ago
 *   running        not finished, no stored review, nothing asked
 * `aarStartedAt` is when the hub last asked (the first ask, then every ask again), so stuck counts
 * from the last ask. `stuckAt` is aarStartedAt + AAR_STUCK_AFTER_MS for a beingWritten or stuck plan,
 * so a client can turn a row stuck at that moment without polling; null otherwise.
 *
 * Ask (ask again, or ask for a review): sends the plan's leader session the review pack and
 * questions as the hub does when the plan's last card closes, then sets aarStartedAt to now and
 * clears a skip. Refused per plan when the plan is not finished, has its review, or has no leader
 * session (none made it, or that session was deleted); nothing changes then, and nothing changes
 * when the send fails. Skip sets skippedAt; refused when the review is stored. Unskip clears it
 * (the toast's undo); a plan not skipped is an ok no-op answering its row.
 *
 * Make cards (POST /lessons/cards): each lesson that is `toDecide` and still at the sent version is
 * approved by the owner and gets one backlog card in its from plan's project, on no plan, titled
 * from its class (cut to the card title limit; the full text is in the notes), with the change
 * target, done-when, cause, when it applies, cost, and a line naming the lesson and its plan. A
 * lesson that already has a card answers ok false and carries `current`: a retry never makes a
 * second card. Reject archives each `toDecide` lesson with the one reason. Reopen restores a lesson
 * a reject archived to the status and reason it had; any other archived lesson is refused
 * ("reopen it with a PATCH to approved"). A stale version, a lesson not found, or one that cannot
 * take the move is that item's ok false.
 */

export const AAR_STUCK_AFTER_MS = 24 * 60 * 60 * 1000;
export const BULK_MAX = 100;

const IdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

const uniqueIds = (ids: Array<number>): boolean => new Set(ids).size === ids.length;

const LessonItemSchema = v.strictObject({ id: IdSchema, version: IdSchema });

const LessonListSchema = v.pipe(
  v.array(LessonItemSchema),
  v.minLength(1, 'Name at least one lesson'),
  v.maxLength(BULK_MAX, `At most ${BULK_MAX} lessons at once`),
  v.check((items) => uniqueIds(items.map((item) => item.id)), 'A lesson is named twice'),
);

// POST /lessons/cards and /lessons/reopen: each lesson with the version the client read.
export const LessonBulkSchema = v.strictObject({ lessons: LessonListSchema });

export type LessonBulk = v.InferOutput<typeof LessonBulkSchema>;

// POST /lessons/reject: one reason for every lesson.
export const LessonRejectSchema = v.strictObject({
  lessons: LessonListSchema,
  reason: v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(2000)),
});

export type LessonReject = v.InferOutput<typeof LessonRejectSchema>;

// POST /lesson-reviews/ask, /skip and /unskip.
export const PlanIdsSchema = v.strictObject({
  planIds: v.pipe(
    v.array(IdSchema),
    v.minLength(1, 'Name at least one plan'),
    v.maxLength(BULK_MAX, `At most ${BULK_MAX} plans at once`),
    v.check(uniqueIds, 'A plan is named twice'),
  ),
});

export type PlanIds = v.InferOutput<typeof PlanIdsSchema>;

export const reviewStates = [
  'running',
  'reviewed',
  'beingWritten',
  'stuck',
  'neverReviewed',
] as const;
export const reviewGroups = [
  'toDecide',
  'reviewStuck',
  'reviewBeingWritten',
  'closedNeverReviewed',
  'allDecided',
] as const;

export type ReviewState = (typeof reviewStates)[number];
export type ReviewGroup = (typeof reviewGroups)[number];

// A plan's row of GET /board/reviews, with where its review stands now.
export const LessonReviewPlanRowSchema = v.object({
  ...PlanReviewRowSchema.entries,
  state: v.picklist(reviewStates),
  // when a beingWritten plan turns stuck, or when a stuck one did; null for any other state
  stuckAt: v.nullable(v.string()),
  // when the owner skipped the review; null when never or undone
  skippedAt: v.nullable(v.string()),
  // the agent whose planning session is asked for the review; null when no live session made the plan
  leaderAgentId: v.nullable(v.number()),
});

// One item of the stored review with the lessons that answer it, in lesson id order.
export const LedgerItemSchema = v.object({
  // 1-based place in its section, as a lesson's aarItem.number names it
  number: v.number(),
  // a cause, a sustain item, an improve line, or what went right
  text: v.string(),
  // why it went right; null for any other item
  why: v.nullable(v.string()),
  // text copied from the pack, and the pack line it came from; null for an improve item
  quote: v.nullable(v.string()),
  source: v.nullable(v.string()),
  lessons: v.array(LessonViewSchema),
});

// A section of the review, in the order the page lists them: cause, sustain, improve, wentRight.
export const LedgerSectionSchema = v.object({
  kind: v.picklist(aarItemKinds),
  items: v.array(LedgerItemSchema),
});

export const LessonReviewPlanSchema = v.object({
  group: v.picklist(reviewGroups),
  plan: LessonReviewPlanRowSchema,
  // null until the leader's review is stored; then its kind and sections (only those its kind has)
  review: v.nullable(
    v.object({ kind: v.picklist(aarKinds), sections: v.array(LedgerSectionSchema) }),
  ),
  // lessons that answer no item: every lesson of a plan with no review, and the old ones
  unlinked: v.array(LessonViewSchema),
  counts: v.object({
    toDecide: v.number(),
    // approved with a card
    carded: v.number(),
    // archived
    rejected: v.number(),
    // everything else (approved and sent, applied)
    other: v.number(),
    total: v.number(),
  }),
});

export type LessonReviewPlan = v.InferOutput<typeof LessonReviewPlanSchema>;

export const LessonReviewsViewSchema = v.object({
  // the server's clock when the page was read, so ages are measured on one clock
  now: v.string(),
  stuckAfterMs: v.number(),
  groups: v.object({
    toDecide: v.array(LessonReviewPlanSchema),
    reviewStuck: v.array(LessonReviewPlanSchema),
    reviewBeingWritten: v.array(LessonReviewPlanSchema),
    closedNeverReviewed: v.array(LessonReviewPlanSchema),
    allDecided: v.array(LessonReviewPlanSchema),
  }),
});

export type LessonReviewsView = v.InferOutput<typeof LessonReviewsViewSchema>;

const failed = {
  ok: v.literal(false),
  error: v.string(),
};

export const LessonDecisionResultSchema = v.variant('ok', [
  v.object({ lessonId: v.number(), ok: v.literal(true), lesson: LessonViewSchema }),
  v.object({ lessonId: v.number(), ...failed, current: v.nullable(LessonViewSchema) }),
]);

export const LessonCardResultSchema = v.variant('ok', [
  v.object({
    lessonId: v.number(),
    ok: v.literal(true),
    lesson: LessonViewSchema,
    card: v.object({ id: v.number(), projectId: v.number(), title: v.string() }),
  }),
  v.object({ lessonId: v.number(), ...failed, current: v.nullable(LessonViewSchema) }),
]);

export const PlanReviewResultSchema = v.variant('ok', [
  v.object({ planId: v.number(), ok: v.literal(true), plan: LessonReviewPlanSchema }),
  v.object({ planId: v.number(), ...failed }),
]);

export const LessonDecisionResultsSchema = v.object({
  results: v.array(LessonDecisionResultSchema),
});
export const LessonCardResultsSchema = v.object({ results: v.array(LessonCardResultSchema) });
export const PlanReviewResultsSchema = v.object({ results: v.array(PlanReviewResultSchema) });

export type LessonDecisionResults = v.InferOutput<typeof LessonDecisionResultsSchema>;
export type LessonCardResults = v.InferOutput<typeof LessonCardResultsSchema>;
export type PlanReviewResults = v.InferOutput<typeof PlanReviewResultsSchema>;
