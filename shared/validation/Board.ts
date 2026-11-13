import * as v from 'valibot';
import { ExperimentRecordSchema, StrategicRecordSchema } from './PlanStyles';
import { StoredAarSchema } from './Aar';
import { TaskVerificationViewSchema, verdicts } from './Verification';
import type { HubToolName } from './Claude';

/*
 * The task board (migrations 52 and 54; server/modules/board/). Cards (tasks) move through one fixed
 * status vocabulary; plans group them; todos are a worker's own steps on a card. Every row belongs
 * to the signed-in user, and another user's row answers 404 like a missing one. Dates are ISO text
 * on the wire. Every write answers with the whole row, which the client swaps into its state
 * (.claude/rules/transport-and-state.md).
 *
 * Routes, under /api/v1:
 *   GET    /board?project=<id>|none     BoardView; no param is the global board, `none` only cards
 *                                       with no project
 *   GET    /board/waiting               TaskView[]: cards blocked on Patrick, newest statusChangedAt first
 *   GET    /tasks/:id/history           TaskEventView[], oldest first
 *   POST   /tasks                       TaskView; TaskCreateSchema
 *   PATCH  /tasks/:id                   TaskView; TaskUpdateSchema (carries `version`); `trigger`
 *                                       is text, cardDone, date or fileChange (TaskTriggerSchema)
 *   POST   /tasks/:id/move              TaskView; TaskMoveSchema (carries `version`)
 *   POST   /tasks/:id/todos             TaskTodoView; TaskTodoCreateSchema
 *   PATCH  /todos/:id                   TaskTodoView; TaskTodoUpdateSchema
 *   DELETE /todos/:id                   TaskTodoRemoved
 *   GET    /plans/:id                   BoardPlanPageView: the plan with its markdown body and
 *                                       its record fields (see "The plan record" below), among
 *                                       them intentReading, the planner's own reading of the intent
 *   GET    /plans/:id/planning          PlanPlanningView: what the plan's guided planning recorded:
 *                                       its leader and its R5 hard-to-undo answer
 *   POST   /plans                       BoardPlanPageView; BoardPlanCreateSchema
 *   PATCH  /plans/:id                   BoardPlanPageView; BoardPlanUpdateSchema (carries `version`)
 *   GET    /board/grants                BoardGrantView[]
 *   PUT    /board/grants                BoardGrantView[]; the body is the whole list and replaces it
 *                                       (one agent's own rows are also set by PUT /agents/:id
 *                                       boardGrants, Agent.ts)
 *
 * Errors follow ErrorResponse.ts: 400 invalid input (a card, plan, agent or project the body
 * names that is not the user's included), 404 a missing card, todo or plan, and 409 with
 * `{ error, current }` for a stale `version`, a refused move or a dependency cycle, `current`
 * being the fresh row (BoardConflictSchema), for the client to swap in.
 *
 * Moves: the owner may make any move, with two refusals that hold for every mover: a card does not
 * move to the status it is in, and queued to inProgress is refused (409) while a dependsOn card is
 * not at or past the gate (hubSettings.taskDependencyGate). A move to blocked needs a `reason`,
 * and `blockedBy` is 'lead' unless the body says 'patrick'. The owner moving a blockedBy 'patrick'
 * card to inProgress must send `decision` ('approved' | 'rejected'; rejected needs `reason`, the
 * note), and `decision` on any other move is a 400. A plan's approval card (its approvalTaskId)
 * takes no move but that decision (409), and no card of a plan awaiting approval or rejected (or of
 * a plan below one) moves into inProgress, needsReview, inReview or done (409). Moving to parked needs no trigger; the
 * trigger is set with PATCH while the card is parked. A parked card whose trigger fires moves to
 * backlog with triggerFiredAt set: a cardDone trigger when its card reaches done (at once if it
 * is done already), a date trigger once `at` has come (at once if it is past when set, else on the
 * hub's sweep, every 30 seconds), and a fileChange trigger when a commit touching `path` lands on
 * the main branch of the card's project workspace after the trigger was set (on the sweep). A
 * fileChange trigger needs the card to be in a project whose workspace is ready (400 otherwise),
 * and a card holding one refuses a projectId change that does not also set or clear the trigger.
 *
 * The plan record (migration 62): a plan has a level, a style and a rigor, a parent plan and the
 * plan it supersedes (each one of the user's plans, never itself, and never one that leads back to
 * it through the same link: 400), the OPORD paragraphs, its intent's source, its style's own
 * fields and its measures. When a plan has paragraphs, the server renders `body` from
 * them on every write (renderPlanBody), so a reader has one field to read, and a body sent with
 * paragraphs in place is a 400; a plan with no paragraphs keeps the body it was given. Setting
 * paragraphs to null leaves the last rendered body as a hand-written one. intentSource and
 * intentMessageId travel together: 'quoted' needs the id of the stored message the intent was
 * quoted from (one in the user's own sessions), and 'approved' or null takes none. styleFields
 * travels with `style` and is checked against that style's schema (planStyles); changing the
 * style without sending styleFields clears them.
 *
 * Socket: rowUpdated kinds task (TaskView), taskTodo (TaskTodoView), taskTodoRemoved
 * (TaskTodoRemoved) and boardPlan (BoardPlanView, without the body or the page's record fields), for every row a write changed, including the
 * rows a move changed as a side effect (RowUpdated.ts).
 */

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

// A card that was accepted and not finished: still in its worker's hands. A dependency falling back
// below the gate flags such a card (board/write.ts), and the Usage page keeps it with the session
// that took it (usageStats/attribution.ts holds); any other status ends that hold.
export const workingStatuses: ReadonlyArray<TaskStatus> = [
  'inProgress',
  'needsReview',
  'inReview',
  'blocked',
];

// The order of the flow the dependency gate reads. Blocked, parked and cancelled sit outside it.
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

// Whether a card in `status` satisfies a dependency under `gate`: at the gate or later in the flow.
// A status outside the flow never does.
export const meetsGate = (status: TaskStatus, gate: DependencyGate): boolean => {
  const rank = flowOrder.indexOf(status);
  return rank !== -1 && rank >= flowOrder.indexOf(gate);
};

export const blockedByValues = ['lead', 'patrick'] as const;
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
const TitleSchema = v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(300));
const NotesSchema = v.pipe(v.string(), v.maxLength(200_000));
const ShortTextSchema = v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(2000));
const LinksSchema = v.pipe(v.array(ShortTextSchema), v.maxLength(100));
const DependsOnSchema = v.pipe(v.array(IdSchema), v.maxLength(200));

/*
 * One done criterion of a card's exit test and where its proof lives: what a worker passes to
 * move_task when it finishes a card that has an exit test, and what the card keeps (tasks.claims,
 * migration 81). For a spike, the criterion is an exit question and the evidence its finding.
 */
export const ClaimSchema = v.strictObject({
  criterion: ShortTextSchema,
  evidence: ShortTextSchema,
});

export const ClaimsSchema = v.pipe(v.array(ClaimSchema), v.maxLength(100));

export type Claim = v.InferOutput<typeof ClaimSchema>;

// A verifier's verdict (Verification.ts), and what a verifier session passes to submit_verdict.
export { verdicts } from './Verification';
export type { Verdict } from './Verification';

export const VerdictSchema = v.strictObject({
  verdict: v.picklist(verdicts),
  findings: v.pipe(v.array(ShortTextSchema), v.maxLength(20)),
});

// After this many failed verifications of a card its leader may no longer send it back to the
// worker: it fixes the card itself or escalates it (board/verify.ts).
export const VERIFY_FAIL_LIMIT = 3;

// An allowed list of verifier agents: the org's (PUT /org/verifiers) or a plan's own.
export const VerifierAgentIdsSchema = v.pipe(
  v.array(IdSchema),
  v.maxLength(50),
  v.check((ids) => new Set(ids).size === ids.length, 'An agent is listed twice'),
);

// What a worker passes to report_understanding: its one-line restatement of the card, and the
// points it could not settle (empty when none).
export const UnderstandingSchema = v.strictObject({
  restatement: ShortTextSchema,
  unclear: v.pipe(v.array(ShortTextSchema), v.maxLength(20)),
});

export type Understanding = v.InferOutput<typeof UnderstandingSchema>;

/*
 * What a fileChange trigger watches: a path relative to the repository root, or a Bun.Glob pattern
 * (`*` stays inside one folder, `**` crosses folders). A path names a file or a folder, and a folder
 * matches everything under it. No leading slash, no backslash, no `.` or `..` segment.
 */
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

// Whether an ISO time's date and clock fields name a real moment: 2026-02-31 or 24:30 parse in
// JavaScript by rolling over into the next month or day, so the fields are checked to come back
// unchanged.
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

// A parked card's trigger: free text for a person to judge, "this card reached done", "this time
// has come", or "a commit touching this path landed on the project's main branch".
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

export const TaskCreateSchema = v.strictObject({
  title: TitleSchema,
  notes: v.optional(NotesSchema),
  // backlog (the default) or queued
  status: v.optional(v.picklist(['backlog', 'queued'])),
  projectId: v.optional(v.nullable(IdSchema)),
  planId: v.optional(v.nullable(IdSchema)),
  assignedAgentId: v.optional(v.nullable(IdSchema)),
  exitTest: v.optional(v.nullable(NotesSchema)),
  links: v.optional(LinksSchema),
  dependsOn: v.optional(DependsOnSchema),
});

export type TaskCreate = v.InferOutput<typeof TaskCreateSchema>;

// The fields a PATCH may set; the body also carries the `version` the card was edited from.
export const TaskFieldsSchema = v.partial(
  v.object({
    title: TitleSchema,
    notes: NotesSchema,
    projectId: v.nullable(IdSchema),
    planId: v.nullable(IdSchema),
    assignedAgentId: v.nullable(IdSchema),
    exitTest: v.nullable(NotesSchema),
    links: LinksSchema,
    dependsOn: DependsOnSchema,
    // null clears it; only a parked card has one set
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
  // read only when `to` is blocked; defaults to 'lead'
  blockedBy: v.optional(v.picklist(blockedByValues)),
  // the owner's answer to a blockedBy 'patrick' card; the board (moves.ts) says where it is required
  decision: v.optional(v.picklist(decisions)),
});

export type TaskMove = v.InferOutput<typeof TaskMoveSchema>;

export const TaskTodoCreateSchema = v.strictObject({
  text: ShortTextSchema,
  done: v.optional(v.boolean()),
  // defaults to the end of the list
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

/*
 * The plan styles (.claude/plans/planning-tool-decisions.md, "Level and style grid"), each with the
 * level it runs at and the schema of its own fields (styleFields). A style is added here as data;
 * its fields schema is written when the style itself is designed and built, and until then the
 * style takes no fields (styleFields must be null). Routing, recon and the after action review are
 * sequences that write to a plan, not styles a plan has, so they are not listed.
 */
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

// The OPORD paragraphs in the order a plan is filled and its body is rendered, with each heading.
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

// Every paragraph is optional: a plan is filled one paragraph at a time.
export const PlanParagraphsSchema = v.strictObject({
  situation: v.optional(ParagraphTextSchema),
  mission: v.optional(ParagraphTextSchema),
  intent: v.optional(ParagraphTextSchema),
  execution: v.optional(ParagraphTextSchema),
  support: v.optional(ParagraphTextSchema),
  commandSignal: v.optional(ParagraphTextSchema),
});

export type PlanParagraphs = v.InferOutput<typeof PlanParagraphsSchema>;

// The limits on what the planner writes about the owner's intent (O4's reading and unsure), named so
// the question, the tool description and the schema say the same numbers.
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

// What boardPlans.intentReading holds (migration 84): the planner's own reading of the plan's
// intent, never the owner's words (those are paragraphs.intent), the questions the owner could answer
// to correct it (an empty list: nothing is unclear), and when the hub stored it (an ISO time).
export const IntentReadingSchema = v.object({
  reading: v.string(),
  unsure: v.array(v.string()),
  writtenAt: v.string(),
});

export type IntentReading = v.InferOutput<typeof IntentReadingSchema>;

/*
 * A plan's markdown body rendered from its paragraphs: one "## Heading" section per paragraph that
 * holds text, in OPORD order, separated by a blank line. A paragraph that is missing or only
 * whitespace is left out, so a plan with no text in any paragraph renders an empty body.
 */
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

// The plan record's fields as a create or a PATCH takes them; null clears a nullable one.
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
  // the plan's own allowed verifier agents, replacing the org's list for its cards; null goes back
  // to the org's list, [] allows none
  verifierAgentIds: v.optional(v.nullable(VerifierAgentIdsSchema)),
};

interface PlanRecordBody {
  intentSource?: IntentSource | null | undefined;
  intentMessageId?: number | null | undefined;
  style?: PlanStyle | null | undefined;
  styleFields?: Record<string, unknown> | null | undefined;
}

// Why the intent fields of a body do not fit together, or null when they do.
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

// Why the style fields of a body do not fit its style, or null when they do.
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

// A plan's project (migration 93): a create names one, and an edit may move it but never to null.
export const PLAN_PROJECT_REQUIRED = 'Every plan belongs to a project: projectId is required';
const PlanProjectSchema = v.pipe(v.number(PLAN_PROJECT_REQUIRED), v.safeInteger(), v.minValue(1));
export const BoardPlanCreateSchema = v.pipe(
  v.strictObject({
    title: TitleSchema,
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
    title: v.optional(TitleSchema),
    status: v.optional(StatusSchema),
    projectId: v.optional(PlanProjectSchema),
    body: v.optional(NotesSchema),
    ...planRecordEntries,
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

// PUT /board/grants: the whole list; a repeated pair is refused.
export const BoardGrantsPutSchema = v.pipe(
  v.array(BoardGrantSchema),
  v.check(
    (grants) =>
      new Set(grants.map((grant) => `${grant.agentId}:${grant.status}`)).size === grants.length,
    'A grant is listed twice',
  ),
);

export type BoardGrantView = v.InferOutput<typeof BoardGrantSchema>;

// Statuses each once, in the board's order (taskStatuses): how an agent's boardGrants are listed.
export const inStatusOrder = (statuses: ReadonlyArray<TaskStatus>): Array<TaskStatus> =>
  taskStatuses.filter((status) => statuses.includes(status));

// One agent's board edit access, as PUT /agents/:id takes it: the statuses whose cards it may move
// out of. Each status once; the list is stored in the board's order whatever order it came in.
export const AgentBoardGrantsSchema = v.pipe(
  v.array(StatusSchema),
  v.check((statuses) => new Set(statuses).size === statuses.length, 'A status is listed twice'),
  v.transform((statuses) => inStatusOrder(statuses)),
);

// Why an agent holds a board tool: its boardScope, or its boardGrants rows.
export type BoardToolReason = 'scope' | 'grants';

const BOARD_READ_TOOLS = ['mcp__hub__read_board', 'mcp__hub__read_task'] as const;
const BOARD_MOVE_TOOL = 'mcp__hub__move_task';

/*
 * The hub tools an agent's board settings grant it, on top of its own tool list and its org lines
 * (server/modules/org/reach.ts grantedHubTools calls this, and a client previewing a draft calls it
 * too). Any grant gives read_board, read_task and move_task, since a status it may move cards out of
 * is no use unseen; boardScope 'all' gives read_board and read_task. With both, each tool is listed
 * once and the reads are held by 'scope': boardScope is the read setting, so its reason stands for
 * them, and move_task is held by 'grants'. Neither gives nothing. In hubTools order. A tool the
 * agent's own tool list already names is still listed here; whether to show it as the agent's own
 * is the caller's to decide.
 */
export const boardHeldTools = ({
  boardScope,
  grants,
}: {
  boardScope: BoardScope;
  grants: ReadonlyArray<TaskStatus>;
}): Array<{ tool: HubToolName; by: BoardToolReason }> => {
  const granted = grants.length > 0;
  const reads = (by: BoardToolReason): Array<{ tool: HubToolName; by: BoardToolReason }> =>
    BOARD_READ_TOOLS.map((tool) => ({ tool, by }));
  if (boardScope === 'all') {
    return [
      ...(granted ? [{ tool: BOARD_MOVE_TOOL, by: 'grants' } as const] : []),
      ...reads('scope'),
    ];
  }
  return granted ? [{ tool: BOARD_MOVE_TOOL, by: 'grants' }, ...reads('grants')] : [];
};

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
  // who made the latest move into blocked, while the card is blocked; null otherwise. name is the
  // agent's, the owner's, or "Hub"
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
  // what the worker claimed when it finished the card (migration 81); null until it did
  claims: v.nullable(ClaimsSchema),
  // the verifier lenses planning picked for the card (migration 82); empty: its leader verifies
  verifyLenses: v.array(v.string()),
  // how many verification rounds of the card failed (migration 82)
  failedVerifications: v.number(),
  // the verifier sessions of the card's latest round, in launch order; empty when none ran
  verifications: v.array(TaskVerificationViewSchema),
  blockedBy: v.nullable(v.picklist(blockedByValues)),
  blockedReason: v.nullable(v.string()),
  triggerKind: v.nullable(v.picklist(triggerKinds)),
  triggerText: v.nullable(v.string()),
  triggerTaskId: v.nullable(v.number()),
  // a date trigger's time, ISO
  triggerAt: v.nullable(v.string()),
  // a fileChange trigger's path or glob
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

export const BoardPlanViewSchema = v.object({
  id: v.number(),
  userId: v.number(),
  projectId: v.number(),
  title: v.string(),
  status: StatusSchema,
  level: v.nullable(v.picklist(planLevels)),
  // a planStyles name; a string, so a plan whose style has since left the list still reads
  style: v.nullable(v.string()),
  rigor: v.picklist(planRigors),
  parentPlanId: v.nullable(v.number()),
  supersedesPlanId: v.nullable(v.number()),
  // a gated plan's approval (migration 94), asked on card approvalTaskId; null: not gated
  approval: v.nullable(v.picklist(['pending', 'approved', 'rejected'])),
  approvalTaskId: v.nullable(v.number()),
  version: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type BoardPlanView = v.InferOutput<typeof BoardPlanViewSchema>;

// One plan with its markdown body and record fields: what GET /plans/:id and the plan writes
// answer. The board list and the socket's boardPlan frame carry the light shape above, so a client
// fetches the page on demand.
export const BoardPlanPageViewSchema = v.object({
  ...BoardPlanViewSchema.entries,
  body: v.string(),
  paragraphs: v.nullable(PlanParagraphsSchema),
  intentSource: v.nullable(v.picklist(intentSources)),
  // the stored message a quoted intent came from; null once that message is deleted
  intentMessageId: v.nullable(v.number()),
  styleFields: v.nullable(StyleFieldsSchema),
  measures: v.array(PlanMeasureSchema),
  // the plan's own allowed verifier agents; null: the org's list applies (GET /org/verifiers)
  verifierAgentIds: v.nullable(v.array(v.number())),
  // the planner's reading of the intent and what it is unsure of (migration 84), written at the
  // plan's commit; null for a plan from before it. The owner's own words stay in paragraphs.intent.
  intentReading: v.nullable(IntentReadingSchema),
  // the leader's after action review, once submitted (migration 83; server/modules/board/aar.ts)
  aar: v.nullable(StoredAarSchema),
  // when the hub woke the leader with the review; null before the plan's last card closes
  aarStartedAt: v.nullable(v.string()),
});

export type BoardPlanPageView = v.InferOutput<typeof BoardPlanPageViewSchema>;

export const BoardViewSchema = v.object({
  plans: v.array(BoardPlanViewSchema),
  tasks: v.array(TaskViewSchema),
  todos: v.array(TaskTodoViewSchema),
});

export type BoardView = v.InferOutput<typeof BoardViewSchema>;

// One line of a card's history. actorName is the owner's name, the agent's name (null when the
// agent has since been deleted) or 'Hub' for a change the hub made itself.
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
  at: v.string(),
});

export type TaskEventView = v.InferOutput<typeof TaskEventViewSchema>;

// A 409 from the board: the message, and the fresh row the client swaps in.
export const BoardConflictSchema = v.object({
  error: v.string(),
  current: v.union([TaskViewSchema, BoardPlanViewSchema]),
});

export type BoardConflict = v.InferOutput<typeof BoardConflictSchema>;
