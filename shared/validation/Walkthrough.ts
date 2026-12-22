import * as v from 'valibot';

export const WALKTHROUGH_STEPS_MAX = 30;
export const STEP_TITLE_MAX = 200;
export const STEP_BODY_MAX = 6000;
export const STEP_QUESTION_MAX = 1000;
export const STEP_OPTION_MAX = 200;
export const STEP_REASON_MAX = 500;
export const STEP_OPTIONS_MIN = 2;
export const STEP_OPTIONS_MAX = 4;
const PRESS_ANSWER_MAX = 4000;

const stepStates = ['ahead', 'current', 'stuck', 'done', 'skipped', 'removed'] as const;
const StepStateSchema = v.picklist(stepStates);

const walkthroughStates = ['live', 'finished', 'ended'] as const;
const WalkthroughStateSchema = v.picklist(walkthroughStates);
export type WalkthroughState = v.InferOutput<typeof WalkthroughStateSchema>;

const pressKinds = ['done', 'skip', 'back', 'answer'] as const;
const PressKindSchema = v.picklist(pressKinds);
export type PressKind = v.InferOutput<typeof PressKindSchema>;

const pressStates = ['queued', 'delivered', 'failed'] as const;
const PressStateSchema = v.picklist(pressStates);
export type PressState = v.InferOutput<typeof PressStateSchema>;

const StepOptionSchema = v.object({
  label: v.pipe(v.string(), v.minLength(1), v.maxLength(STEP_OPTION_MAX)),
  goTo: v.nullable(v.string()),
});

const StepQuestionSchema = v.object({
  text: v.pipe(v.string(), v.minLength(1), v.maxLength(STEP_QUESTION_MAX)),
  options: v.pipe(
    v.array(StepOptionSchema),
    v.minLength(STEP_OPTIONS_MIN),
    v.maxLength(STEP_OPTIONS_MAX),
  ),
});
export type StepQuestion = v.InferOutput<typeof StepQuestionSchema>;
const StepAnswerSchema = v.object({
  picked: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  text: v.nullable(v.string()),
});
export type StepAnswer = v.InferOutput<typeof StepAnswerSchema>;

const StepChangeSchema = v.object({
  field: v.picklist(['title', 'body', 'question', 'nextOpen']),
  from: v.string(),
  to: v.string(),
});
export type StepChange = v.InferOutput<typeof StepChangeSchema>;

const StepSchema = v.object({
  key: v.string(),
  title: v.string(),
  body: v.string(),
  nextOpen: v.boolean(),
  question: v.nullable(StepQuestionSchema),
  state: StepStateSchema,
  postedAt: v.nullable(v.string()),
  resolvedAt: v.nullable(v.string()),
  stuckAt: v.nullable(v.string()),
  stuckText: v.nullable(v.string()),
  answer: v.nullable(StepAnswerSchema),
  added: v.nullable(v.object({ reason: v.string(), at: v.string() })),
  edited: v.nullable(
    v.object({ reason: v.string(), at: v.string(), changes: v.array(StepChangeSchema) }),
  ),
  removed: v.nullable(v.object({ reason: v.string(), at: v.string() })),
});
export type Step = v.InferOutput<typeof StepSchema>;

const PressViewSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  stepKey: v.string(),
  kind: PressKindSchema,
  answer: v.nullable(StepAnswerSchema),
  state: PressStateSchema,
  failure: v.nullable(v.string()),
  createdAt: v.string(),
  deliveredAt: v.nullable(v.string()),
});
export type PressView = v.InferOutput<typeof PressViewSchema>;

export const WalkthroughViewSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  sessionId: v.pipe(v.string(), v.uuid()),
  sessionIds: v.array(v.pipe(v.string(), v.uuid())),
  liveSessionId: v.pipe(v.string(), v.uuid()),
  agentName: v.string(),
  title: v.string(),
  state: WalkthroughStateSchema,
  endReason: v.nullable(v.string()),
  waiting: v.boolean(),
  steps: v.array(StepSchema),
  presses: v.array(PressViewSchema),
  createdAt: v.string(),
  endedAt: v.nullable(v.string()),
});
export type WalkthroughView = v.InferOutput<typeof WalkthroughViewSchema>;

const WalkthroughListSchema = v.object({ walkthroughs: v.array(WalkthroughViewSchema) });
export type WalkthroughList = v.InferOutput<typeof WalkthroughListSchema>;

export const PressBodySchema = v.strictObject({
  stepKey: v.string(),
  kind: PressKindSchema,
  answer: v.optional(
    v.strictObject({
      picked: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
      text: v.nullable(v.pipe(v.string(), v.maxLength(PRESS_ANSWER_MAX))),
    }),
  ),
});
export type PressBody = v.InferOutput<typeof PressBodySchema>;
export const StuckOnSchema = v.strictObject({
  walkthroughId: v.pipe(v.string(), v.uuid()),
  stepKey: v.string(),
});
export type StuckOn = v.InferOutput<typeof StuckOnSchema>;

export const WALKTHROUGH_RETIRED_MESSAGE = "This session is retired. A press can't reach it.";

export const walkthroughErrorCodes = ['sessionRetired', 'notCurrent'] as const;
export type WalkthroughErrorCode = (typeof walkthroughErrorCodes)[number];
