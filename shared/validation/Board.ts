import * as v from 'valibot';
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
 *   GET    /plans/:id                   BoardPlanPageView: the plan with its markdown body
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
 * note), and `decision` on any other move is a 400. Moving to parked needs no trigger; the
 * trigger is set with PATCH while the card is parked. A parked card whose trigger fires moves to
 * backlog with triggerFiredAt set: a cardDone trigger when its card reaches done (at once if it
 * is done already), a date trigger once `at` has come (at once if it is past when set, else on the
 * hub's sweep, every 30 seconds), and a fileChange trigger when a commit touching `path` lands on
 * the main branch of the card's project workspace after the trigger was set (on the sweep). A
 * fileChange trigger needs the card to be in a project whose workspace is ready (400 otherwise),
 * and a card holding one refuses a projectId change that does not also set or clear the trigger.
 *
 * Socket: rowUpdated kinds task (TaskView), taskTodo (TaskTodoView), taskTodoRemoved
 * (TaskTodoRemoved) and boardPlan (BoardPlanView, without the body), for every row a write changed, including the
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

export const BoardPlanCreateSchema = v.strictObject({
  title: TitleSchema,
  status: v.optional(StatusSchema),
  projectId: v.optional(v.nullable(IdSchema)),
  body: v.optional(NotesSchema),
});

export const BoardPlanUpdateSchema = v.pipe(
  v.strictObject({
    version: VersionSchema,
    title: v.optional(TitleSchema),
    status: v.optional(StatusSchema),
    projectId: v.optional(v.nullable(IdSchema)),
    body: v.optional(NotesSchema),
  }),
  v.check((body) => Object.keys(body).length > 1, 'Name at least one field to change'),
);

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
  projectId: v.nullable(v.number()),
  title: v.string(),
  status: StatusSchema,
  version: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type BoardPlanView = v.InferOutput<typeof BoardPlanViewSchema>;

// One plan with its markdown body: what GET /plans/:id and the plan writes answer. The board list
// and the socket's boardPlan frame carry the light shape above, so a client fetches the page on demand.
export const BoardPlanPageViewSchema = v.object({
  ...BoardPlanViewSchema.entries,
  body: v.string(),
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
