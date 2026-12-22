import * as v from 'valibot';
import { MessageTextSchema } from './Socket';

/*
 * Lessons (migrations 62, 90 and 144; server/modules/board/lessons.ts): what an after action review
 * learned, one row per lesson, owned by the signed-in user. A lesson is a class of problem with its
 * cause, when it applies, a change target (a planning question, rule, runbook, agent, tool or check)
 * and an end state that shows the change was made, plus optionally its cost and the card and session
 * it came from. It links to exactly one `from` plan, the plan whose review wrote it, and to any
 * number of `applied` plans. A lesson is never deleted: an archived one stays readable with its
 * reason.
 *
 * Statuses: an agent's record_lesson writes a lesson as pending, or as parked when its `from` plan
 * already has three lessons. A lead of the writing agent (review_lesson) approves or archives a
 * pending or parked one. The owner may approve a pending, parked or archived one, archive a
 * pending, parked or approved one, and mark an approved one applied once its change is made and
 * its end state checked. Archiving needs a reason. Every review records who made it. Besides the
 * owner, only the agent the lesson was sent to marks it applied (mark_lesson_applied): the session
 * it was sent to, or a hand_off successor of that session, moving an approved lesson to applied by
 * the owner's move. The marking agent is recorded in `appliedByAgentId`; reviewedByKind and
 * reviewedByAgentId keep the approver: moving a lesson to applied, by anyone, never writes them. A
 * lesson never sent, or sent to another session, is refused, and an applied one answers as applied
 * already. mark_lesson_applied takes the plan the change was made in (`planId`, one of the user's
 * plans) and links it as an `applied` plan in the same write; the owner's PATCH to applied links
 * one when it carries `planId`, and a PATCH with `planId` and any other status is refused. A move
 * that gives no reason keeps the reason an earlier review gave; a parked lesson's stored-as-parked
 * reason ends with the move.
 *
 * Sending: the owner may send a lesson to an agent once (modules/board/lessonSend.ts): to one of
 * their sessions as their next message there, or as the first message of a new session of one of
 * their agents, in a project attached to it or in none. Sending approves a pending, parked or
 * archived lesson first, by the owner's move, then hands the message over as the chat does, then
 * stores where it went (`dispatchedSessionId`, `dispatchedAt`). The approval commits before the
 * message is handed over, so a send that fails there leaves the lesson approved and not sent, and
 * the 409 says so and carries it; it can be sent again. A deleted session nulls
 * `dispatchedSessionId` and keeps `dispatchedAt`: the lesson still reads as sent.
 *
 * Routes, under /api/v1, for the owner only:
 *   GET    /lessons?status=<status>&plan=<id>   LessonView[], newest first; `plan` matches a lesson
 *                                               linked to that plan either way
 *   GET    /lessons/:id                         LessonView
 *   PATCH  /lessons/:id                         LessonView; LessonUpdateSchema (carries `version`)
 *   POST   /lessons/:id/send                    LessonView, sent; LessonSendSchema (carries
 *                                               `version`)
 * Another user's lesson answers 404 like a missing one, and so does a send to another user's
 * session or agent. A stale version, a status the lesson cannot move to from where it is, a lesson
 * already sent (or being sent) or applied, and a send that failed after its approval, answer 409
 * with `{ error, current }`, `current` the fresh lesson. Socket: rowUpdated kind `lesson`
 * (LessonView) for every lesson written, reviewed or sent, by an agent or the owner
 * (RowUpdated.ts).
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

// The owner's PATCH: a status, the reason an archive needs (kept as the lesson's statusReason), and the applied plan.
export const LessonUpdateSchema = v.pipe(
  v.strictObject({
    version: IdSchema,
    status: v.picklist(['approved', 'archived', 'applied']),
    reason: v.optional(ReasonSchema),
    planId: v.optional(IdSchema),
  }),
  v.check(
    (body) => body.status !== 'archived' || body.reason !== undefined,
    'Archiving a lesson needs a reason',
  ),
  v.check(
    (body) => body.planId === undefined || body.status === 'applied',
    'A plan goes only with moving a lesson to applied',
  ),
);

export type LessonUpdate = v.InferOutput<typeof LessonUpdateSchema>;

// Where the owner sends a lesson: one of their sessions, or a new session of one of their agents in
// a project attached to it (null: no project). The message is the owner's own text, trimmed, as
// the chat takes it (Socket.ts).
export const LessonSendSchema = v.strictObject({
  version: IdSchema,
  target: v.union([
    v.strictObject({ sessionId: v.pipe(v.string(), v.uuid('A session id')) }),
    v.strictObject({ agentId: IdSchema, projectId: v.nullable(IdSchema) }),
  ]),
  message: v.pipe(MessageTextSchema, v.minLength(1, 'Required')),
});

export type LessonSend = v.InferOutput<typeof LessonSendSchema>;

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
  // who last approved or archived it; null while pending or parked
  reviewedByKind: v.nullable(v.picklist(lessonReviewerKinds)),
  reviewedByAgentId: v.nullable(v.number()),
  // the session the owner sent it to; null when never sent, and once that session is deleted
  dispatchedSessionId: v.nullable(v.string()),
  // when it was sent; null when never sent, kept when the session is deleted
  dispatchedAt: v.nullable(v.string()),
  // the agent that marked it applied (mark_lesson_applied), kept apart from the reviewer who
  // approved it; null when the owner marked it, while it is not applied, and once that agent is deleted
  appliedByAgentId: v.nullable(v.number()),
  fromPlanId: v.number(),
  appliedPlanIds: v.array(v.number()),
  version: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type LessonView = v.InferOutput<typeof LessonViewSchema>;
