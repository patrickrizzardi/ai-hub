import * as v from 'valibot';
import { ExperimentRecordSchema, StrategicRecordSchema } from './PlanStyles';
import { StoredAarSchema } from './Aar';
import { ClaimEvidenceSchema } from './ClaimEvidence';
import { TaskVerificationViewSchema, verdicts } from './Verification';

export const taskStatuses = [
  'backlog',
  'queued',
  'inProgress',
  'needsReview',
  'inReview',
  'blocked',
  'parked',
  'done',
  'cancelled',
] as const;

export type TaskStatus = (typeof taskStatuses)[number];

export const workingStatuses: ReadonlyArray<TaskStatus> = [
  'inProgress',
  'needsReview',
  'inReview',
  'blocked',
];

const flowOrder: ReadonlyArray<TaskStatus> = [
  'backlog',
  'queued',
  'inProgress',
  'needsReview',
  'inReview',
  'done',
];

export const dependencyGates = ['done', 'inReview', 'needsReview'] as const;

export type DependencyGate = (typeof dependencyGates)[number];

export const meetsGate = (status: TaskStatus, gate: DependencyGate): boolean => {
  const rank = flowOrder.indexOf(status);
  return rank !== -1 && rank >= flowOrder.indexOf(gate);
};

export const blockedByValues = ['lead', 'owner'] as const;
export const decisions = ['approved', 'rejected'] as const;
export const triggerKinds = ['text', 'cardDone', 'date', 'fileChange'] as const;
export const actorKinds = ['owner', 'agent', 'hub'] as const;
export const watchKinds = ['task', 'plan'] as const;
export const boardScopes = ['reach', 'all'] as const;

export type BlockedBy = (typeof blockedByValues)[number];
export type Decision = (typeof decisions)[number];
export type TriggerKind = (typeof triggerKinds)[number];
export type ActorKind = (typeof actorKinds)[number];
export type BoardScope = (typeof boardScopes)[number];

const StatusSchema = v.picklist(taskStatuses);
const IdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const VersionSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
export const BOARD_TITLE_MAX = 300;
export const BoardTitleSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'A title is required.'),
  v.maxLength(BOARD_TITLE_MAX, `A title is at most ${BOARD_TITLE_MAX} characters.`),
);
const NotesSchema = v.pipe(v.string(), v.maxLength(200_000));
const ShortTextSchema = v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(2000));
const LinksSchema = v.pipe(v.array(ShortTextSchema), v.maxLength(100));
const DependsOnSchema = v.pipe(v.array(IdSchema), v.maxLength(200));

export const ClaimSchema = v.strictObject({
  criterion: ShortTextSchema,
  evidence: ClaimEvidenceSchema,
});

export const ClaimsSchema = v.pipe(v.array(ClaimSchema), v.maxLength(100));

export type Claim = v.InferOutput<typeof ClaimSchema>;

export { verdicts } from './Verification';
export type { Verdict } from './Verification';

export const VerdictSchema = v.strictObject({
  verdict: v.picklist(verdicts),
  findings: v.pipe(v.array(ShortTextSchema), v.maxLength(20)),
});

export const DEFAULT_VERIFY_LENSES: ReadonlyArray<string> = ['test', 'code'];

export const NO_VERIFY_LENS = 'none';

export const VerifierAgentIdsSchema = v.pipe(
  v.array(IdSchema),
  v.maxLength(50),
  v.check((ids) => new Set(ids).size === ids.length, 'An agent is listed twice'),
);

export const UnderstandingSchema = v.strictObject({
  restatement: ShortTextSchema,
  unclear: v.pipe(v.array(ShortTextSchema), v.maxLength(20)),
});

export type Understanding = v.InferOutput<typeof UnderstandingSchema>;

export const TriggerPathSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'Required'),
  v.maxLength(1000),
  v.check((path) => !path.startsWith('/'), 'A path is relative to the repository root'),
  v.check(
    (path) =>
      !/[\\\0]/.test(path) && !path.split('/').some((part) => part === '.' || part === '..'),
    'A path may not hold a backslash or a . or .. segment',
  ),
);

const isCalendarTime = (text: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(text);
  if (match === null) return false;
  const [year, month, day, hour, minute, second] = match
    .slice(1)
    .map((field) => Number.parseInt(field, 10) || 0);
  const moment = new Date(
    Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 0, hour ?? 0, minute ?? 0, second ?? 0),
  );
  return (
    moment.getUTCFullYear() === year &&
    moment.getUTCMonth() === (month ?? 1) - 1 &&
    moment.getUTCDate() === day &&
    moment.getUTCHours() === hour &&
    moment.getUTCMinutes() === minute &&
    moment.getUTCSeconds() === second
  );
};

export const TaskTriggerSchema = v.variant('kind', [
  v.object({ kind: v.literal('text'), text: ShortTextSchema }),
  v.object({
    kind: v.literal('cardDone'),
    taskId: IdSchema,
    text: v.optional(ShortTextSchema),
  }),
  v.object({
    kind: v.literal('date'),
    at: v.pipe(
      v.string(),
      v.isoTimestamp('An ISO time, such as 2026-11-02T09:00:00Z'),
      v.check(isCalendarTime, 'That date does not exist'),
    ),
    text: v.optional(ShortTextSchema),
  }),
  v.object({
    kind: v.literal('fileChange'),
    path: TriggerPathSchema,
    text: v.optional(ShortTextSchema),
  }),
]);

export type TaskTrigger = v.InferOutput<typeof TaskTriggerSchema>;

const VerifyLensesSchema = v.pipe(
  v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  v.maxLength(20),
);

export const TaskCreateSchema = v.strictObject({
  title: BoardTitleSchema,
  notes: v.optional(NotesSchema),
  status: v.optional(v.picklist(['backlog', 'queued'])),
  projectId: v.optional(v.nullable(IdSchema)),
  planId: v.optional(v.nullable(IdSchema)),
  assignedAgentId: v.optional(v.nullable(IdSchema)),
  exitTest: v.optional(v.nullable(NotesSchema)),
  links: v.optional(LinksSchema),
  dependsOn: v.optional(DependsOnSchema),
  verifyLenses: v.optional(VerifyLensesSchema),
  verifyNoneReason: v.optional(ShortTextSchema),
});

export type TaskCreate = v.InferOutput<typeof TaskCreateSchema>;

export const TaskFieldsSchema = v.partial(
  v.object({
    title: BoardTitleSchema,
    notes: NotesSchema,
    projectId: v.nullable(IdSchema),
    planId: v.nullable(IdSchema),
    assignedAgentId: v.nullable(IdSchema),
    exitTest: v.nullable(NotesSchema),
    links: LinksSchema,
    dependsOn: DependsOnSchema,
    verifyLenses: VerifyLensesSchema,
    verifyNoneReason: ShortTextSchema,
    trigger: v.nullable(TaskTriggerSchema),
  }),
);

export type TaskFields = v.InferOutput<typeof TaskFieldsSchema>;

export const TaskUpdateSchema = v.pipe(
  v.strictObject({ version: VersionSchema, ...TaskFieldsSchema.entries }),
  v.check((body) => Object.keys(body).length > 1, 'Name at least one field to change'),
);

export type TaskUpdate = v.InferOutput<typeof TaskUpdateSchema>;

export const TaskMoveSchema = v.strictObject({
  version: VersionSchema,
  to: StatusSchema,
  reason: v.optional(ShortTextSchema),
  blockedBy: v.optional(v.picklist(blockedByValues)),
  decision: v.optional(v.picklist(decisions)),
});

export type TaskMove = v.InferOutput<typeof TaskMoveSchema>;

export const TaskTodoCreateSchema = v.strictObject({
  text: ShortTextSchema,
  done: v.optional(v.boolean()),
  position: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
});

export const TaskTodoUpdateSchema = v.pipe(
  v.strictObject({
    text: v.optional(ShortTextSchema),
    done: v.optional(v.boolean()),
    position: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
  }),
  v.check((body) => Object.keys(body).length > 0, 'Name at least one field to change'),
);

export const planLevels = ['strategic', 'operational', 'tactical'] as const;
export const planRigors = ['standard', 'precision'] as const;
export const intentSources = ['quoted', 'approved'] as const;
export const measureKinds = ['effectiveness', 'performance'] as const;

export type PlanLevel = (typeof planLevels)[number];
export type PlanRigor = (typeof planRigors)[number];
export type IntentSource = (typeof intentSources)[number];
export type MeasureKind = (typeof measureKinds)[number];

interface PlanStyleEntry {
  level: PlanLevel;
  fields: v.GenericSchema<unknown, Record<string, unknown>> | null;
}

export const planStyles = {
  strategic: { level: 'strategic', fields: StrategicRecordSchema },
  designThinking: { level: 'strategic', fields: null },
  preMortem: { level: 'strategic', fields: null },
  okr: { level: 'strategic', fields: null },
  rapid: { level: 'operational', fields: null },
  mdmp: { level: 'operational', fields: null },
  shapeUp: { level: 'operational', fields: null },
  wardley: { level: 'operational', fields: null },
  research: { level: 'operational', fields: null },
  simulation: { level: 'operational', fields: null },
  marketing: { level: 'operational', fields: null },
  experiment: { level: 'operational', fields: ExperimentRecordSchema },
  troopLeading: { level: 'tactical', fields: null },
  sprint: { level: 'tactical', fields: null },
  spike: { level: 'tactical', fields: null },
} as const satisfies Record<string, PlanStyleEntry>;

export type PlanStyle = keyof typeof planStyles;

const planStyleNames = Object.keys(planStyles) as Array<PlanStyle>;

export const opordParagraphs = [
  ['situation', 'Situation'],
  ['mission', 'Mission'],
  ['intent', 'Intent'],
  ['execution', 'Execution'],
  ['support', 'Support'],
  ['commandSignal', 'Command and signal'],
] as const;

export type OpordParagraph = (typeof opordParagraphs)[number][0];

const ParagraphTextSchema = v.pipe(v.string(), v.maxLength(50_000));

export const PlanParagraphsSchema = v.strictObject({
  situation: v.optional(ParagraphTextSchema),
  mission: v.optional(ParagraphTextSchema),
  intent: v.optional(ParagraphTextSchema),
  execution: v.optional(ParagraphTextSchema),
  support: v.optional(ParagraphTextSchema),
  commandSignal: v.optional(ParagraphTextSchema),
});

export type PlanParagraphs = v.InferOutput<typeof PlanParagraphsSchema>;

export const INTENT_READING_CAPS = { reading: 1000, unsure: 3, unsureItem: 300 } as const;

export const IntentReadingTextSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'Required'),
  v.maxLength(INTENT_READING_CAPS.reading),
);

export const IntentUnsureSchema = v.pipe(
  v.array(
    v.pipe(
      v.string(),
      v.trim(),
      v.minLength(1, 'Required'),
      v.maxLength(INTENT_READING_CAPS.unsureItem),
    ),
  ),
  v.maxLength(INTENT_READING_CAPS.unsure),
);

export const IntentReadingSchema = v.object({
  reading: v.string(),
  unsure: v.array(v.string()),
  writtenAt: v.string(),
});

export type IntentReading = v.InferOutput<typeof IntentReadingSchema>;

export const renderPlanBody = (paragraphs: PlanParagraphs): string =>
  opordParagraphs
    .flatMap(([key, heading]) => {
      const text = paragraphs[key]?.trim() ?? '';
      return text === '' ? [] : [`## ${heading}\n\n${text}`];
    })
    .join('\n\n');

export const PlanMeasureSchema = v.strictObject({
  kind: v.picklist(measureKinds),
  text: ShortTextSchema,
});

export type PlanMeasure = v.InferOutput<typeof PlanMeasureSchema>;

const PlanMeasuresSchema = v.pipe(v.array(PlanMeasureSchema), v.maxLength(50));

const StyleFieldsSchema = v.record(v.string(), v.unknown());

const planRecordEntries = {
  level: v.optional(v.nullable(v.picklist(planLevels))),
  style: v.optional(v.nullable(v.picklist(planStyleNames))),
  rigor: v.optional(v.picklist(planRigors)),
  parentPlanId: v.optional(v.nullable(IdSchema)),
  supersedesPlanId: v.optional(v.nullable(IdSchema)),
  paragraphs: v.optional(v.nullable(PlanParagraphsSchema)),
  intentSource: v.optional(v.nullable(v.picklist(intentSources))),
  intentMessageId: v.optional(v.nullable(IdSchema)),
  styleFields: v.optional(v.nullable(StyleFieldsSchema)),
  measures: v.optional(PlanMeasuresSchema),
  verifierAgentIds: v.optional(v.nullable(VerifierAgentIdsSchema)),
};

interface PlanRecordBody {
  intentSource?: IntentSource | null | undefined;
  intentMessageId?: number | null | undefined;
  style?: PlanStyle | null | undefined;
  styleFields?: Record<string, unknown> | null | undefined;
}

const intentProblem = ({ intentSource, intentMessageId }: PlanRecordBody): string | null => {
  const hasMessage = intentMessageId !== undefined && intentMessageId !== null;
  if (intentSource === 'quoted' && !hasMessage) {
    return 'A quoted intent needs intentMessageId, the stored owner message it was quoted from';
  }
  if (hasMessage && intentSource !== 'quoted') {
    return "intentMessageId goes only with intentSource 'quoted', in the same request";
  }
  return null;
};

const styleFieldsProblem = ({ style, styleFields }: PlanRecordBody): string | null => {
  if (styleFields === undefined || styleFields === null) return null;
  if (style === undefined || style === null) {
    return 'styleFields needs the style they belong to, in the same request';
  }
  const { fields } = planStyles[style] as PlanStyleEntry;
  if (fields === null) return `The ${style} style takes no styleFields yet`;
  const parsed = v.safeParse(fields, styleFields);
  return parsed.success
    ? null
    : `styleFields do not fit the ${style} style: ${parsed.issues[0].message}`;
};

const LineKeySchema = v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(32));

export const PLAN_PROJECT_REQUIRED = 'Every plan belongs to a project: projectId is required';
const PlanProjectSchema = v.pipe(v.number(PLAN_PROJECT_REQUIRED), v.safeInteger(), v.minValue(1));
export const BoardPlanCreateSchema = v.pipe(
  v.strictObject({
    title: BoardTitleSchema,
    status: v.optional(StatusSchema),
    projectId: PlanProjectSchema,
    body: v.optional(NotesSchema),
    ...planRecordEntries,
  }),
  v.check(
    (body) => intentProblem(body) === null,
    (issue) => intentProblem(issue.input) ?? 'Invalid intent',
  ),
  v.check(
    (body) => styleFieldsProblem(body) === null,
    (issue) => styleFieldsProblem(issue.input) ?? 'Invalid styleFields',
  ),
);

export type BoardPlanCreate = v.InferOutput<typeof BoardPlanCreateSchema>;

export const BoardPlanUpdateSchema = v.pipe(
  v.strictObject({
    version: VersionSchema,
    title: v.optional(BoardTitleSchema),
    status: v.optional(StatusSchema),
    projectId: v.optional(PlanProjectSchema),
    body: v.optional(NotesSchema),
    ...planRecordEntries,
    lineKey: v.optional(v.nullable(LineKeySchema)),
    noParentReason: v.optional(v.nullable(ShortTextSchema)),
  }),
  v.check((body) => Object.keys(body).length > 1, 'Name at least one field to change'),
  v.check(
    (body) => intentProblem(body) === null,
    (issue) => intentProblem(issue.input) ?? 'Invalid intent',
  ),
  v.check(
    (body) => styleFieldsProblem(body) === null,
    (issue) => styleFieldsProblem(issue.input) ?? 'Invalid styleFields',
  ),
);

export type BoardPlanUpdate = v.InferOutput<typeof BoardPlanUpdateSchema>;

export const BoardGrantSchema = v.strictObject({ agentId: IdSchema, status: StatusSchema });

export const BoardGrantsPutSchema = v.pipe(
  v.array(BoardGrantSchema),
  v.check(
    (grants) =>
      new Set(grants.map((grant) => `${grant.agentId}:${grant.status}`)).size === grants.length,
    'A grant is listed twice',
  ),
);

export type BoardGrantView = v.InferOutput<typeof BoardGrantSchema>;

export const inStatusOrder = (statuses: ReadonlyArray<TaskStatus>): Array<TaskStatus> =>
  taskStatuses.filter((status) => statuses.includes(status));

export const AgentBoardGrantsSchema = v.pipe(
  v.array(StatusSchema),
  v.check((statuses) => new Set(statuses).size === statuses.length, 'A status is listed twice'),
  v.transform((statuses) => inStatusOrder(statuses)),
);

export { boardHeldTools } from './BoardTools';
export type { BoardToolReason } from './BoardTools';

export const TaskViewSchema = v.object({
  id: v.number(),
  userId: v.number(),
  projectId: v.nullable(v.number()),
  planId: v.nullable(v.number()),
  title: v.string(),
  notes: v.string(),
  status: StatusSchema,
  statusChangedAt: v.string(),
  assignedAgentId: v.nullable(v.number()),
  assignedAgent: v.nullable(v.object({ id: v.number(), name: v.string() })),
  blockedByActor: v.nullable(
    v.object({
      kind: v.picklist(['owner', 'agent', 'hub']),
      agentId: v.nullable(v.number()),
      name: v.nullable(v.string()),
    }),
  ),
  acceptedSessionId: v.nullable(v.string()),
  exitTest: v.nullable(v.string()),
  links: v.array(v.string()),
  claims: v.nullable(ClaimsSchema),
  verifyLenses: v.array(v.string()),
  failedVerifications: v.number(),
  verifyFailLimit: v.nullable(v.number()),
  verifications: v.array(TaskVerificationViewSchema),
  blockedBy: v.nullable(v.picklist(blockedByValues)),
  blockedReason: v.nullable(v.string()),
  triggerKind: v.nullable(v.picklist(triggerKinds)),
  triggerText: v.nullable(v.string()),
  triggerTaskId: v.nullable(v.number()),
  triggerAt: v.nullable(v.string()),
  triggerPath: v.nullable(v.string()),
  triggerFiredAt: v.nullable(v.string()),
  dependencyFlag: v.boolean(),
  dependsOn: v.array(v.number()),
  version: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type TaskView = v.InferOutput<typeof TaskViewSchema>;

export const TaskTodoViewSchema = v.object({
  id: v.number(),
  taskId: v.number(),
  userId: v.number(),
  text: v.string(),
  done: v.boolean(),
  position: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type TaskTodoView = v.InferOutput<typeof TaskTodoViewSchema>;

export const TaskTodoRemovedSchema = v.object({ id: v.number(), taskId: v.number() });

export type TaskTodoRemoved = v.InferOutput<typeof TaskTodoRemovedSchema>;

const planRollupStates = ['notStarted', 'doing', 'done'] as const;

const PlanRollupSchema = v.object({
  state: v.picklist(planRollupStates),
  cards: v.number(),
  cardsDone: v.number(),
});

export type PlanRollup = v.InferOutput<typeof PlanRollupSchema>;

export const BoardPlanViewSchema = v.object({
  id: v.number(),
  userId: v.number(),
  projectId: v.number(),
  title: v.string(),
  intent: v.nullable(v.string()),
  rollup: PlanRollupSchema,
  status: StatusSchema,
  level: v.nullable(v.picklist(planLevels)),
  style: v.nullable(v.string()),
  rigor: v.picklist(planRigors),
  parentPlanId: v.nullable(v.number()),
  lineKey: v.nullable(v.string()),
  supersedesPlanId: v.nullable(v.number()),
  approval: v.nullable(v.picklist(['pending', 'approved', 'rejected'])),
  approvalTaskId: v.nullable(v.number()),
  version: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type BoardPlanView = v.InferOutput<typeof BoardPlanViewSchema>;

export const BoardPlanPageViewSchema = v.object({
  ...BoardPlanViewSchema.entries,
  body: v.string(),
  noParentReason: v.nullable(v.string()),
  paragraphs: v.nullable(PlanParagraphsSchema),
  intentSource: v.nullable(v.picklist(intentSources)),
  intentMessageId: v.nullable(v.number()),
  styleFields: v.nullable(StyleFieldsSchema),
  measures: v.array(PlanMeasureSchema),
  verifierAgentIds: v.nullable(v.array(v.number())),
  intentReading: v.nullable(IntentReadingSchema),
  aar: v.nullable(StoredAarSchema),
  aarStartedAt: v.nullable(v.string()),
});

export type BoardPlanPageView = v.InferOutput<typeof BoardPlanPageViewSchema>;

export const BoardViewSchema = v.object({
  plans: v.array(BoardPlanViewSchema),
  tasks: v.array(TaskViewSchema),
  todos: v.array(TaskTodoViewSchema),
});

export type BoardView = v.InferOutput<typeof BoardViewSchema>;

export const TaskEventViewSchema = v.object({
  id: v.number(),
  taskId: v.number(),
  fromStatus: v.nullable(StatusSchema),
  toStatus: StatusSchema,
  actorKind: v.picklist(actorKinds),
  actorAgentId: v.nullable(v.number()),
  actorSessionId: v.nullable(v.string()),
  actorName: v.nullable(v.string()),
  note: v.nullable(v.string()),
  blockedBy: v.nullable(v.picklist(blockedByValues)),
  at: v.string(),
});

export type TaskEventView = v.InferOutput<typeof TaskEventViewSchema>;

export const BoardConflictSchema = v.object({
  error: v.string(),
  current: v.union([TaskViewSchema, BoardPlanViewSchema]),
});

export type BoardConflict = v.InferOutput<typeof BoardConflictSchema>;
