import * as v from 'valibot';
import { aarItemKinds, aarKinds } from './Aar';
import { LessonViewSchema } from './Lesson';
import { PlanReviewRowSchema } from './PlanReview';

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

export const LessonBulkSchema = v.strictObject({ lessons: LessonListSchema });

export const LessonRejectSchema = v.strictObject({
  lessons: LessonListSchema,
  reason: v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(2000)),
});

export const PlanIdsSchema = v.strictObject({
  planIds: v.pipe(
    v.array(IdSchema),
    v.minLength(1, 'Name at least one plan'),
    v.maxLength(BULK_MAX, `At most ${BULK_MAX} plans at once`),
    v.check(uniqueIds, 'A plan is named twice'),
  ),
});

const reviewStates = ['running', 'reviewed', 'beingWritten', 'stuck', 'neverReviewed'] as const;
export const reviewGroups = [
  'toDecide',
  'reviewStuck',
  'reviewBeingWritten',
  'closedNeverReviewed',
  'allDecided',
] as const;

export type ReviewState = (typeof reviewStates)[number];
export type ReviewGroup = (typeof reviewGroups)[number];

const LessonReviewPlanRowSchema = v.object({
  ...PlanReviewRowSchema.entries,
  state: v.picklist(reviewStates),
  stuckAt: v.nullable(v.string()),
  skippedAt: v.nullable(v.string()),
  leaderAgentId: v.nullable(v.number()),
});

const LedgerItemSchema = v.object({
  number: v.number(),
  text: v.string(),
  why: v.nullable(v.string()),
  quote: v.nullable(v.string()),
  source: v.nullable(v.string()),
  lessons: v.array(LessonViewSchema),
});

const LedgerSectionSchema = v.object({
  kind: v.picklist(aarItemKinds),
  items: v.array(LedgerItemSchema),
});

export const LessonReviewPlanSchema = v.object({
  group: v.picklist(reviewGroups),
  plan: LessonReviewPlanRowSchema,
  review: v.nullable(
    v.object({ kind: v.picklist(aarKinds), sections: v.array(LedgerSectionSchema) }),
  ),
  unlinked: v.array(LessonViewSchema),
  counts: v.object({
    toDecide: v.number(),
    carded: v.number(),
    rejected: v.number(),
    other: v.number(),
    total: v.number(),
  }),
});

export type LessonReviewPlan = v.InferOutput<typeof LessonReviewPlanSchema>;

const LessonReviewsViewSchema = v.object({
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

const LessonDecisionResultSchema = v.variant('ok', [
  v.object({ lessonId: v.number(), ok: v.literal(true), lesson: LessonViewSchema }),
  v.object({ lessonId: v.number(), ...failed, current: v.nullable(LessonViewSchema) }),
]);

const LessonCardResultSchema = v.variant('ok', [
  v.object({
    lessonId: v.number(),
    ok: v.literal(true),
    lesson: LessonViewSchema,
    card: v.object({ id: v.number(), projectId: v.number(), title: v.string() }),
  }),
  v.object({ lessonId: v.number(), ...failed, current: v.nullable(LessonViewSchema) }),
]);

const PlanReviewResultSchema = v.variant('ok', [
  v.object({ planId: v.number(), ok: v.literal(true), plan: LessonReviewPlanSchema }),
  v.object({ planId: v.number(), ...failed }),
]);

const LessonDecisionResultsSchema = v.object({
  results: v.array(LessonDecisionResultSchema),
});
const LessonCardResultsSchema = v.object({ results: v.array(LessonCardResultSchema) });
const PlanReviewResultsSchema = v.object({ results: v.array(PlanReviewResultSchema) });

export type LessonDecisionResults = v.InferOutput<typeof LessonDecisionResultsSchema>;
export type LessonCardResults = v.InferOutput<typeof LessonCardResultsSchema>;
export type PlanReviewResults = v.InferOutput<typeof PlanReviewResultsSchema>;
