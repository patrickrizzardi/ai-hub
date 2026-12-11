import * as v from 'valibot';
import { AgentListViewSchema } from './Agent';
import { hubSettingSpecs } from './HubSettings';
import { IdListSchema } from './IdList';
import { StagedIdsSchema } from './BulkAgent';

/*
 * The org chart: which agent definitions an agent may dispatch, and who may consult whom
 * (orgSeats and orgLines, migration 35; orgOwnerLines, migration 48; server/modules/org/). The
 * owner (the user) is the chart's root and has no seat. A seat is one agent definition placed in
 * the chart; a seat that no delegate line points at has no agent above it, and is attached to the
 * owner only when an owner line is drawn to it.
 *
 *  - delegate line  from a seat to any other seat: the source seat's agent may dispatch the
 *                   target seat's definition and address the sessions it dispatched of it. Where
 *                   the two sit on the canvas decides nothing. A line never points back up its own
 *                   chain (the target already delegates to the source), never forms a loop, and a
 *                   seat can have several delegate lines into it: several leaders.
 *                   Reach is the seat the line is drawn to and no further. backBrief is the
 *                   line's startup back brief switch, off by default; closingChecklist its closing
 *                   checklist switch (the dispatched agent ends its closing reply with what it did
 *                   and did not do), on by default (migration 46).
 *  - consult line   a question line between two seats, in either direction; exempt from the
 *                   upward, loop and one-delegator rules. It grants no dispatch.
 *  - observe line   from an observer seat to a watched seat (migration 162, server/modules/observers/):
 *                   the observer's agent reads what is said in sessions of the watched agent and may
 *                   send a suggestion into them (suggest). It stops, changes and dispatches nothing,
 *                   and grants no dispatch. One seat may have several observe lines out, so it
 *                   watches several agents; exempt from the upward, loop and one-delegator rules
 *                   like a consult line, and attaches nothing. Two seats with an observe line from
 *                   one to the other are allowed.
 *  - owner line     from the owner to a seat, at most one per seat (orgOwnerLines, not orgLines).
 *                   It changes only what the seat's agent is told: that it reports to the owner,
 *                   by name. Nothing the hub enforces reads it (reach, granted hub tools, the
 *                   one-parent and loop rules), and the owner can start any agent whether or not
 *                   its seat has one. A seat may have an owner line and a delegate line in at once.
 *
 * A group (orgGroups, migration 131) is a named box the Design view draws round some seats; a seat
 * is in at most one (orgSeats.groupId). It tells an agent nothing and grants no tool or line, and
 * it belongs to the chart, not to an agent definition. Deleting a group ungroups its seats. One
 * thing does read it: a group can be linked to projects (orgGroupProjects, migration 149), and
 * every agent whose seat is in the group may use those projects, as if attached to it by hand
 * (agentProjects), for as long as its seat is in the group. Sessions already running keep the
 * project they have; only a check made after the change sees it.
 *
 * A seat's maxRunning caps how many sessions of its definition may run at once when an agent
 * dispatches it; null is no cap. The hub's maxRunningSessions setting still caps all of a user's
 * sessions together. x and y are where the editor drew the seat; null until placed.
 *
 * Every write answers with the full row, which a client swaps into its chart; GET /org returns the
 * whole chart and is the source of truth after a reload or a reconnect.
 */

export const orgLineKinds = ['delegate', 'consult', 'observe'] as const;

export const OrgLineKindSchema = v.picklist(
  orgLineKinds,
  'kind must be delegate, consult or observe',
);

export type OrgLineKind = v.InferOutput<typeof OrgLineKindSchema>;

const IdSchema = v.pipe(
  v.number('Must be a positive whole number'),
  v.safeInteger('Must be a positive whole number'),
  v.minValue(1, 'Must be a positive whole number'),
);

// The same bounds as the hub-wide limit: a seat cannot allow more than the hub ever could.
const { min: CAP_MIN, max: CAP_MAX } = hubSettingSpecs.maxRunningSessions;

const MaxRunningSchema = v.nullable(
  v.pipe(
    v.number(),
    v.safeInteger('maxRunning must be a whole number'),
    v.minValue(CAP_MIN, `maxRunning must be at least ${CAP_MIN}, or null for no cap`),
    v.maxValue(CAP_MAX, `maxRunning must be at most ${CAP_MAX}`),
  ),
);

const COORDINATE_LIMIT = 1_000_000;

const CoordinateSchema = v.nullable(
  v.pipe(
    v.number(),
    v.finite('A position must be a finite number'),
    v.minValue(-COORDINATE_LIMIT, `A position must be at least -${COORDINATE_LIMIT}`),
    v.maxValue(COORDINATE_LIMIT, `A position must be at most ${COORDINATE_LIMIT}`),
  ),
);

export const GROUP_NAME_MAX = 60;

// Trimmed, 1 to 60 characters. Unique per owner ignoring case, which only the database can check.
export const GroupNameSchema = v.pipe(
  v.string('A group name must be text'),
  v.trim(),
  v.minLength(1, 'A group name cannot be empty'),
  v.maxLength(GROUP_NAME_MAX, `A group name can be at most ${GROUP_NAME_MAX} characters`),
);

// POST /org/groups and PATCH /org/groups/:id (a rename).
export const OrgGroupInputSchema = v.strictObject(
  { name: GroupNameSchema },
  'A group is an object of name only',
);

export type OrgGroupInput = v.InferOutput<typeof OrgGroupInputSchema>;

// POST /org/groups/assign: put seats in a group, or in none with groupId null. A seat in another
// group moves; a seat is in at most one.
export const OrgGroupAssignSchema = v.strictObject(
  {
    seatIds: v.pipe(
      v.array(IdSchema),
      v.minLength(1, 'seatIds must name at least one seat'),
      v.check((ids) => new Set(ids).size === ids.length, 'seatIds names a seat twice'),
    ),
    groupId: v.nullable(IdSchema),
  },
  'An assignment is an object of seatIds and groupId only',
);

export type OrgGroupAssign = v.InferOutput<typeof OrgGroupAssignSchema>;

// POST /org/seats: place an agent in the chart.
export const OrgSeatInputSchema = v.strictObject(
  {
    agentId: IdSchema,
    maxRunning: v.optional(MaxRunningSchema, null),
    x: v.optional(CoordinateSchema, null),
    y: v.optional(CoordinateSchema, null),
  },
  'A seat is an object of agentId, maxRunning, x and y only',
);

export type OrgSeatInput = v.InferOutput<typeof OrgSeatInputSchema>;

// PATCH /org/seats/:id: the fields named change, the rest stay. A seat's agent never changes:
// delete the seat and place the other agent instead.
export const OrgSeatPatchSchema = v.strictObject(
  {
    maxRunning: v.optional(MaxRunningSchema),
    x: v.optional(CoordinateSchema),
    y: v.optional(CoordinateSchema),
  },
  "Only a seat's maxRunning, x and y can change; to seat another agent, delete this seat and place that one",
);

export type OrgSeatPatch = v.InferOutput<typeof OrgSeatPatchSchema>;

// POST /org/lines, and what a PATCH's merged result must be.
export const OrgLineInputSchema = v.pipe(
  v.strictObject(
    {
      fromSeatId: IdSchema,
      toSeatId: IdSchema,
      kind: OrgLineKindSchema,
      backBrief: v.optional(v.boolean(), false),
      closingChecklist: v.optional(v.boolean(), true),
    },
    'A line is an object of fromSeatId, toSeatId, kind, backBrief and closingChecklist only',
  ),
  v.check(
    (line) => line.kind === 'delegate' || !line.backBrief,
    'A back brief can only be switched on for a delegate line',
  ),
);

export type OrgLineInput = v.InferOutput<typeof OrgLineInputSchema>;

// PATCH /org/lines/:id: the fields named change, the rest stay; the result is checked as a new
// line would be (the line itself left out of the chart it is checked against).
export const OrgLinePatchSchema = v.strictObject(
  {
    fromSeatId: v.optional(IdSchema),
    toSeatId: v.optional(IdSchema),
    kind: v.optional(OrgLineKindSchema),
    backBrief: v.optional(v.boolean()),
    closingChecklist: v.optional(v.boolean()),
  },
  'A line is an object of fromSeatId, toSeatId, kind, backBrief and closingChecklist only',
);

export type OrgLinePatch = v.InferOutput<typeof OrgLinePatchSchema>;

// Times as ISO text, as they arrive in JSON.
export const OrgSeatViewSchema = v.object({
  id: v.number(),
  agentId: v.number(),
  maxRunning: v.nullable(v.number()),
  x: v.nullable(v.number()),
  y: v.nullable(v.number()),
  groupId: v.nullable(v.number()),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type OrgSeatView = v.InferOutput<typeof OrgSeatViewSchema>;

export const OrgLineViewSchema = v.object({
  id: v.number(),
  fromSeatId: v.number(),
  toSeatId: v.number(),
  kind: OrgLineKindSchema,
  backBrief: v.boolean(),
  closingChecklist: v.boolean(),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type OrgLineView = v.InferOutput<typeof OrgLineViewSchema>;

// POST /org/owner-lines: draw a line from the owner to one of the user's seats.
export const OrgOwnerLineInputSchema = v.strictObject(
  { seatId: IdSchema },
  'An owner line is an object of seatId only',
);

export type OrgOwnerLineInput = v.InferOutput<typeof OrgOwnerLineInputSchema>;

export const OrgOwnerLineViewSchema = v.object({
  id: v.number(),
  seatId: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type OrgOwnerLineView = v.InferOutput<typeof OrgOwnerLineViewSchema>;

// PUT /org/groups/projects: link projects to groups, and unlink them, for 1 to 100 groups at once,
// all or nothing (the groups' version of PUT /agents/bulk). A change already true of a group
// does nothing to it; an id cannot be on both sides.
export const OrgGroupProjectsRequestSchema = v.strictObject(
  {
    groupIds: v.pipe(
      IdListSchema,
      v.minLength(1, 'groupIds must name at least one group'),
      v.maxLength(100, 'groupIds may name at most 100 groups'),
    ),
    changes: v.strictObject({ projects: StagedIdsSchema }, 'changes is an object of projects only'),
  },
  'The body is an object of groupIds and changes only',
);

export type OrgGroupProjectsRequest = v.InferOutput<typeof OrgGroupProjectsRequestSchema>;

// projectIds are the projects linked to the group, ascending.
export const OrgGroupViewSchema = v.object({
  id: v.number(),
  name: v.string(),
  projectIds: v.array(v.number()),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type OrgGroupView = v.InferOutput<typeof OrgGroupViewSchema>;

// GET /org: the user's whole chart, seats, lines, owner lines and groups each by id, and the owner's
// name (the user's name) for the You node.
export const OrgChartViewSchema = v.object({
  seats: v.array(OrgSeatViewSchema),
  lines: v.array(OrgLineViewSchema),
  ownerLines: v.array(OrgOwnerLineViewSchema),
  groups: v.array(OrgGroupViewSchema),
  ownerName: v.string(),
});

export type OrgChartView = v.InferOutput<typeof OrgChartViewSchema>;

/*
 * The chart's shape by agent id, what a write_org request is checked against and judged stale by
 * (docs/org-write-design.md): the agents with a seat, every line by its two ends' agents, and the
 * agents whose seat has a line from the owner, each list in ascending order, and the groups with
 * the agents whose seat is in each (groups by name, ignoring case; members ascending). An agent has
 * at most one seat, so its id names its seat. Positions, maxRunning and a line's switches are not
 * in it. A change stored before groups existed has no groups: read as none.
 */
export const OrgShapeGroupSchema = v.object({ name: v.string(), agentIds: v.array(v.number()) });

export type OrgShapeGroup = v.InferOutput<typeof OrgShapeGroupSchema>;

export const OrgShapeSchema = v.object({
  seats: v.array(v.number()),
  lines: v.array(v.object({ from: v.number(), to: v.number(), kind: OrgLineKindSchema })),
  ownerLines: v.array(v.number()),
  groups: v.optional(v.array(OrgShapeGroupSchema), []),
});

export type OrgShape = v.InferOutput<typeof OrgShapeSchema>;

export const ORG_EDITS_MAX = 20;

// A line by its two ends' agents and its kind; a consult line may be named in either direction.
const LineEnds = { from: IdSchema, to: IdSchema, kind: OrgLineKindSchema };

/*
 * One edit of a write_org request, each seat named by its agent's id. A line is never moved in
 * place: moving one is a removeLine and an addLine. A new line takes the defaults (no back brief,
 * a closing checklist); switches, positions and maxRunning are the owner's alone. A group is named
 * by its name (ignoring case), a seat in it by its agent's id; a group added earlier in the same
 * request can be assigned to. assignSeatsToGroup with group null takes the seats out of any group.
 */
export const OrgEditSchema = v.variant(
  'op',
  [
    v.strictObject({ op: v.literal('addSeat'), agentId: IdSchema }),
    v.strictObject({ op: v.literal('removeSeat'), agentId: IdSchema }),
    v.strictObject({ op: v.literal('addLine'), ...LineEnds }),
    v.strictObject({ op: v.literal('removeLine'), ...LineEnds }),
    v.strictObject({ op: v.literal('changeLineKind'), ...LineEnds, newKind: OrgLineKindSchema }),
    v.strictObject({ op: v.literal('addOwnerLine'), agentId: IdSchema }),
    v.strictObject({ op: v.literal('removeOwnerLine'), agentId: IdSchema }),
    v.strictObject({ op: v.literal('addGroup'), name: GroupNameSchema }),
    v.strictObject({
      op: v.literal('renameGroup'),
      name: GroupNameSchema,
      newName: GroupNameSchema,
    }),
    v.strictObject({ op: v.literal('removeGroup'), name: GroupNameSchema }),
    v.strictObject({
      op: v.literal('assignSeatsToGroup'),
      agentIds: v.pipe(
        v.array(IdSchema),
        v.minLength(1, 'agentIds must name at least one agent'),
        v.check((ids) => new Set(ids).size === ids.length, 'agentIds names an agent twice'),
      ),
      group: v.nullable(GroupNameSchema),
    }),
  ],
  'op must be addSeat, removeSeat, addLine, removeLine, changeLineKind, addOwnerLine, removeOwnerLine, addGroup, renameGroup, removeGroup or assignSeatsToGroup',
);

export type OrgEdit = v.InferOutput<typeof OrgEditSchema>;

export const OrgEditsSchema = v.pipe(
  v.array(OrgEditSchema),
  v.minLength(1, 'edits must name at least one edit'),
  v.maxLength(ORG_EDITS_MAX, `edits may name at most ${ORG_EDITS_MAX} edits; split the change`),
);

export interface OrgSeatAttributes {
  id: number;
  userId: number;
  agentId: number;
  maxRunning: number | null;
  x: number | null;
  y: number | null;
  groupId: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrgGroupAttributes {
  id: number;
  userId: number;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrgGroupProjectAttributes {
  groupId: number;
  projectId: number;
  userId: number;
  createdAt: Date;
}

export interface OrgLineAttributes {
  id: number;
  userId: number;
  fromSeatId: number;
  toSeatId: number;
  kind: OrgLineKind;
  backBrief: boolean;
  closingChecklist: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrgOwnerLineAttributes {
  id: number;
  userId: number;
  seatId: number;
  createdAt: Date;
  updatedAt: Date;
}

/*
 * The org's verifier setting (GET and PUT /org/verifiers, migration 82): the agents allowed to
 * verify finished cards (server/modules/board/verify.ts). A plan may replace the list with its own
 * (BoardPlan verifierAgentIds). Each agent verifies through its verifierLens; an allowed agent with
 * no lens is never launched. An empty list means no verifiers: a card goes to its leader as before.
 * The PUT body is the whole list and replaces it.
 */
export const OrgVerifiersPutSchema = v.strictObject({
  verifierAgentIds: v.pipe(
    v.array(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
    v.maxLength(50),
    v.check((ids) => new Set(ids).size === ids.length, 'An agent is listed twice'),
  ),
});

export interface OrgVerifiersView {
  verifierAgentIds: Array<number>;
  updatedAt: string | null;
}

/*
 * The answers of the group writes that change what agents may use. `agents` are the full rows
 * (with status, as GET /agents sends them) of the agents whose projects changed, ascending by id,
 * which a client swaps into its agents with no refetch; an agent whose projects did not change is
 * not in it.
 *  - PUT /org/groups/projects        { groups, agents }: the groups named, by id, as they are after.
 *  - POST /org/groups/assign         { seats, agents }: the updated seats, by id.
 *  - DELETE /org/groups/:id          { agents }, 200.
 *  - DELETE /org/seats/:id           { agents }, 200: the seat's agent, when it lost the projects of its group.
 */
export const OrgGroupProjectsAnswerSchema = v.object({
  groups: v.array(OrgGroupViewSchema),
  agents: v.array(AgentListViewSchema),
});

export type OrgGroupProjectsAnswer = v.InferOutput<typeof OrgGroupProjectsAnswerSchema>;

export const OrgGroupAssignAnswerSchema = v.object({
  seats: v.array(OrgSeatViewSchema),
  agents: v.array(AgentListViewSchema),
});

export type OrgGroupAssignAnswer = v.InferOutput<typeof OrgGroupAssignAnswerSchema>;

export const OrgGroupDeleteAnswerSchema = v.object({ agents: v.array(AgentListViewSchema) });

export type OrgGroupDeleteAnswer = v.InferOutput<typeof OrgGroupDeleteAnswerSchema>;

export const OrgSeatDeleteAnswerSchema = v.object({ agents: v.array(AgentListViewSchema) });

export type OrgSeatDeleteAnswer = v.InferOutput<typeof OrgSeatDeleteAnswerSchema>;
