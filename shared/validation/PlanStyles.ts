import * as v from 'valibot';

/*
 * The style records of the planning styles that keep one (boardPlans.styleFields, checked by
 * Board.ts planStyles): what a strategic or experiment plan's guided planning recorded, in
 * structured form, beside the OPORD paragraphs rendered from it. Every answer the sequence gave
 * stands in `answers` by its question key, as the planning tool stored it
 * (shared/planning/strategic.ts, experiment.ts); the fields beside it are what the hub reads back.
 */

const Id = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const Key = v.pipe(v.string(), v.minLength(1), v.maxLength(32));
const Day = v.pipe(v.string(), v.isoDate());

// One answer reopened on a parent plan by a test that proved it wrong (plan_revise_parent), and
// the answer as it stood, kept in `revisions`.
const ReopenedSchema = v.object({
  question: Key,
  finding: v.string(),
  fromPlanId: Id,
  fromTaskId: Id,
  at: v.string(),
});

export const StrategicRecordSchema = v.object({
  answers: v.record(v.string(), v.unknown()),
  target: v.object({ number: v.number(), unit: v.string(), by: Day }),
  // the owner's cap from S2: this plan's own; 0 is no paid spend, with no currency or period
  spendCap: v.object({
    amount: v.number(),
    currency: v.nullable(v.string()),
    period: v.nullable(v.string()),
    committed: v.number(),
  }),
  // the lines of effort: each a record of its child, planned just in time, never a plan of its own
  lines: v.array(
    v.object({
      key: Key,
      childType: v.string(),
      after: v.array(Key),
      owner: Id,
      // the child plans opened on the line so far, oldest first
      childPlanIds: v.array(Id),
    }),
  ),
  reviewBy: Day,
  // 1 at the commit, and one more each time a test reopens an answer
  revision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  reopened: v.array(ReopenedSchema),
  revisions: v.array(
    v.object({ ...ReopenedSchema.entries, revision: v.number(), answer: v.unknown() }),
  ),
});

export type StrategicRecord = v.InferOutput<typeof StrategicRecordSchema>;

export const ExperimentRecordSchema = v.object({
  answers: v.record(v.string(), v.unknown()),
  parentPlanId: Id,
  lineKey: Key,
  round: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  roundCap: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  // the declared cost of the round, counted against the parent's spend cap
  cost: v.object({ amount: v.number(), currency: v.string() }),
  // when the decision rule was written: at the commit, before any card of the round existed
  decisionRuleAt: v.string(),
  cards: v.object({
    setup: Id,
    cells: v.record(v.string(), Id),
    approvals: v.record(v.string(), Id),
    readout: Id,
    decision: Id,
  }),
});

export type ExperimentRecord = v.InferOutput<typeof ExperimentRecordSchema>;
