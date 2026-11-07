import * as v from 'valibot';

/*
 * Lessons (migration 62; server/modules/board/lessons.ts): what an after action review learned, one
 * row per lesson, owned by the signed-in user. A lesson is a class of problem with its cause, when it
 * applies, a change target (a planning question, rule, runbook, agent, tool or check) and an end
 * state that shows the change was made, plus optionally its cost and the card and session it came
 * from. It links to exactly one `from` plan, the plan whose review wrote it, and to any number of
 * `applied` plans. A lesson is never deleted: an archived one stays readable with its reason.
 *
 * Statuses: an agent's record_lesson writes a lesson as pending, or as parked when its `from` plan
 * already has three lessons. A lead of the writing agent (review_lesson) approves or archives a
 * pending or parked one. The owner may approve a pending, parked or archived one, archive a
 * pending, parked or approved one, and mark an approved one applied once its change is made and
 * its end state checked. Archiving needs a reason. Every review records who made it.
 *
 * Routes, under /api/v1, for the owner only:
 *   GET    /lessons?status=<status>&plan=<id>   LessonView[], newest first; `plan` matches a lesson
 *                                               linked to that plan either way
 *   GET    /lessons/:id                         LessonView
 *   PATCH  /lessons/:id                         LessonView; LessonUpdateSchema (carries `version`)
 * Another user's lesson answers 404 like a missing one. A stale version, or a status the lesson
 * cannot move to from where it is, answers 409 with `{ error, current }`, `current` the fresh
 * lesson. Socket: rowUpdated kind `lesson` (LessonView) for every lesson written or reviewed, by an
 * agent or the owner (RowUpdated.ts).
 */

export const lessonStatuses = ['pending', 'approved', 'parked', 'applied', 'archived'] as const;
export const changeTargetKinds = [
  'planQuestion',
  'rule',
  'runbook',
  'agent',
  'tool',
  'check',
] as const;
export const lessonPlanKinds = ['from', 'applied'] as const;
export const lessonReviewerKinds = ['owner', 'agent'] as const;

export type LessonStatus = (typeof lessonStatuses)[number];
export type ChangeTargetKind = (typeof changeTargetKinds)[number];
export type LessonReviewerKind = (typeof lessonReviewerKinds)[number];

// How many lessons one plan's review records as pending; the next ones are stored as parked.
export const LESSONS_PER_PLAN = 3;

// The statuses a lesson in each status may move to, by who moves it; a status not listed moves
// nowhere. The server refuses any other move, and the owner's pages offer exactly these.
export const AGENT_MOVES: Partial<Record<LessonStatus, ReadonlyArray<LessonStatus>>> = {
  pending: ['approved', 'archived'],
  parked: ['approved', 'archived'],
};

export const OWNER_MOVES: Partial<Record<LessonStatus, ReadonlyArray<LessonStatus>>> = {
  pending: ['approved', 'archived'],
  parked: ['approved', 'archived'],
  approved: ['archived', 'applied'],
  archived: ['approved'],
};

const IdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const LessonTextSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'Required'),
  v.maxLength(4000),
);
const ReasonSchema = v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(2000));

// What record_lesson writes; the writing agent comes from the run, never from the input.
export const LessonRecordSchema = v.strictObject({
  class: LessonTextSchema,
  cause: LessonTextSchema,
  appliesWhen: LessonTextSchema,
  changeTargetKind: v.picklist(changeTargetKinds),
  changeTarget: LessonTextSchema,
  endState: LessonTextSchema,
  cost: v.optional(v.nullable(LessonTextSchema)),
  fromPlanId: IdSchema,
  instanceTaskId: v.optional(v.nullable(IdSchema)),
  instanceSessionId: v.optional(v.nullable(v.pipe(v.string(), v.uuid('A session id')))),
});

export type LessonRecord = v.InferOutput<typeof LessonRecordSchema>;

// An agent's review (review_lesson): approve or archive, with the reason an archive needs.
export const LessonReviewSchema = v.pipe(
  v.strictObject({
    status: v.picklist(['approved', 'archived']),
    reason: v.optional(ReasonSchema),
  }),
  v.check(
    (body) => body.status !== 'archived' || body.reason !== undefined,
    'Archiving a lesson needs a reason',
  ),
);

export type LessonReview = v.InferOutput<typeof LessonReviewSchema>;

// The owner's PATCH: a status, and the reason an archive needs (kept as the lesson's statusReason).
export const LessonUpdateSchema = v.pipe(
  v.strictObject({
    version: IdSchema,
    status: v.picklist(['approved', 'archived', 'applied']),
    reason: v.optional(ReasonSchema),
  }),
  v.check(
    (body) => body.status !== 'archived' || body.reason !== undefined,
    'Archiving a lesson needs a reason',
  ),
);

export type LessonUpdate = v.InferOutput<typeof LessonUpdateSchema>;

export const LessonQuerySchema = v.object({
  status: v.optional(v.picklist(lessonStatuses)),
  plan: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^[1-9]\d*$/, 'Must be a plan id'),
      v.transform(Number),
      v.safeInteger(),
    ),
  ),
});

export const LessonViewSchema = v.object({
  id: v.number(),
  userId: v.number(),
  class: v.string(),
  cause: v.string(),
  appliesWhen: v.string(),
  changeTargetKind: v.picklist(changeTargetKinds),
  changeTarget: v.string(),
  endState: v.string(),
  cost: v.nullable(v.string()),
  instanceTaskId: v.nullable(v.number()),
  instanceSessionId: v.nullable(v.string()),
  status: v.picklist(lessonStatuses),
  // why it is in its status: an archive's reason, why it was parked, or a reviewer's note
  statusReason: v.nullable(v.string()),
  // null once the writing agent is deleted
  writtenByAgentId: v.nullable(v.number()),
  // who reviewed it last; null while pending or parked
  reviewedByKind: v.nullable(v.picklist(lessonReviewerKinds)),
  reviewedByAgentId: v.nullable(v.number()),
  fromPlanId: v.number(),
  appliedPlanIds: v.array(v.number()),
  version: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type LessonView = v.InferOutput<typeof LessonViewSchema>;
