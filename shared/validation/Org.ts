import * as v from 'valibot';
import { capPeriods, Currency, Money } from '../planning/strategic';
import type { CapPeriod } from '../planning/strategic';
import { hubSettingSpecs } from './HubSettings';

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
 *  - owner line     from the owner to a seat, at most one per seat (orgOwnerLines, not orgLines).
 *                   It changes only what the seat's agent is told: that it reports to the owner,
 *                   by name. Nothing the hub enforces reads it (reach, granted hub tools, the
 *                   one-parent and loop rules), and the owner can start any agent whether or not
 *                   its seat has one. A seat may have an owner line and a delegate line in at once.
 *
 * A seat's maxRunning caps how many sessions of its definition may run at once when an agent
 * dispatches it; null is no cap. The hub's maxRunningSessions setting still caps all of a user's
 * sessions together. x and y are where the editor drew the seat; null until placed.
 *
 * Every write answers with the full row, which a client swaps into its chart; GET /org returns the
 * whole chart and is the source of truth after a reload or a reconnect.
 */

export const orgLineKinds = ['delegate', 'consult'] as const;

export const OrgLineKindSchema = v.picklist(orgLineKinds, 'kind must be delegate or consult');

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

// GET /org: the user's whole chart, seats, lines and owner lines each by id, and the owner's name
// (the user's name) for the You node.
export const OrgChartViewSchema = v.object({
  seats: v.array(OrgSeatViewSchema),
  lines: v.array(OrgLineViewSchema),
  ownerLines: v.array(OrgOwnerLineViewSchema),
  ownerName: v.string(),
});

export type OrgChartView = v.InferOutput<typeof OrgChartViewSchema>;

/*
 * The chart's shape by agent id, what a write_org request is checked against and judged stale by
 * (docs/org-write-design.md): the agents with a seat, every line by its two ends' agents, and the
 * agents whose seat has a line from the owner, each list in ascending order. An agent has at most
 * one seat, so its id names its seat. Positions, maxRunning and a line's switches are not in it.
 */
export const OrgShapeSchema = v.object({
  seats: v.array(v.number()),
  lines: v.array(v.object({ from: v.number(), to: v.number(), kind: OrgLineKindSchema })),
  ownerLines: v.array(v.number()),
});

export type OrgShape = v.InferOutput<typeof OrgShapeSchema>;

export const ORG_EDITS_MAX = 20;

// A line by its two ends' agents and its kind; a consult line may be named in either direction.
const LineEnds = { from: IdSchema, to: IdSchema, kind: OrgLineKindSchema };

/*
 * One edit of a write_org request, each seat named by its agent's id. A line is never moved in
 * place: moving one is a removeLine and an addLine. A new line takes the defaults (no back brief,
 * a closing checklist); switches, positions and maxRunning are the owner's alone.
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
  ],
  'op must be addSeat, removeSeat, addLine, removeLine, changeLineKind, addOwnerLine or removeOwnerLine',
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
  createdAt: Date;
  updatedAt: Date;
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
 * The owner's spend cap (GET and PUT /org/spend-cap, migration 91): the most a strategic plan and
 * its child plans may commit, in the currency's major units (at most two decimals) per period. Only
 * the owner sets it; a planner restates or lowers it in a plan (S2), never raises it, and the planning
 * tool refuses a plan or a round whose committed cost goes over it. 0 is no cap set, which allows
 * nothing; a cap above 0 names its currency (three capitals, such as USD) and its period. The PUT
 * body is the whole setting and replaces it.
 */
export const OrgSpendCapPutSchema = v.pipe(
  v.strictObject({
    amount: Money,
    currency: v.nullable(Currency),
    period: v.nullable(v.picklist(capPeriods)),
  }),
  v.check(
    (cap) => cap.amount === 0 || (cap.currency !== null && cap.period !== null),
    'A cap above 0 needs its currency and period',
  ),
);

export type OrgSpendCapPut = v.InferOutput<typeof OrgSpendCapPutSchema>;

export interface OrgSpendCapView {
  amount: number;
  currency: string | null;
  period: CapPeriod | null;
  updatedAt: string | null;
}
