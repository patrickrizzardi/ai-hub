import type { HubToolName } from '../validation/Claude';
import type { OrgEdit, OrgLineKind, OrgShape } from '../validation/Org';
import {
  LINE_KIND_ARROW,
  LINE_KIND_NOUN,
  lineRefusal,
  toolsGrantedByLines,
  unattachedIds,
} from './orgChart';
import type { Chart, LineCandidate } from './orgChart';

/*
 * write_org's edits over an org chart's shape (shared/validation/Org.ts OrgShape, seats named by
 * their agent's id; docs/org-write-design.md). Pure, so the hub checks a proposal with it before
 * anything is stored (library/changeKinds.ts), and the Inbox works out what an org change does
 * from the two shapes a request holds.
 *
 * applyChartEdits walks the edits in order and refuses whatever the Design page's own checks
 * refuse: an agent that is not the owner's, a seat that is missing or already there, every
 * lineRefusal rule for a line added or changed, a line or a line from the owner that is not there
 * to remove, a second line from the owner to one seat, and edits that change nothing (a kind
 * changed to itself, or a request whose chart after is the chart before). The refusal names the
 * edit by its number and says what to do instead, for the agent that proposed it.
 *
 * A group is cosmetic (shared/validation/Org.ts): its edits are walked and refused like any other
 * (a name taken ignoring case, a group that is not there, a seat that is missing), but nothing in
 * orgEffectOf reads groups, since they grant and change no permission.
 */

type NameOf = (agentId: number) => string;

const arrow = (kind: OrgLineKind): string => LINE_KIND_ARROW[kind];

/**
 * One edit as a sentence, seats by their agents' names: what the Inbox lists, and how a refusal
 * names the edit. `owner` is how the owner is named: "you" to the owner, "the owner" to an agent.
 */
export const editSentence = (edit: OrgEdit, nameOf: NameOf, owner: string): string => {
  switch (edit.op) {
    case 'addSeat':
      return `Add a seat for ${nameOf(edit.agentId)}`;
    case 'removeSeat':
      return `Remove the seat of ${nameOf(edit.agentId)}`;
    case 'addLine':
      return `Add ${LINE_KIND_NOUN[edit.kind]}: ${nameOf(edit.from)} ${arrow(edit.kind)} ${nameOf(edit.to)}`;
    case 'removeLine':
      return `Remove the ${edit.kind} line ${nameOf(edit.from)} ${arrow(edit.kind)} ${nameOf(edit.to)}`;
    case 'changeLineKind':
      return `Change the line ${nameOf(edit.from)} ${arrow(edit.kind)} ${nameOf(edit.to)} from ${edit.kind} to ${edit.newKind}`;
    case 'addOwnerLine':
      return `Add a line from ${owner} to ${nameOf(edit.agentId)}`;
    case 'removeOwnerLine':
      return `Remove the line from ${owner} to ${nameOf(edit.agentId)}`;
    case 'addGroup':
      return `Add the group "${edit.name}"`;
    case 'renameGroup':
      return `Rename the group "${edit.name}" to "${edit.newName}"`;
    case 'removeGroup':
      return `Remove the group "${edit.name}" (its seats are left ungrouped)`;
    case 'assignSeatsToGroup':
    default:
      return edit.group === null
        ? `Take ${edit.agentIds.map(nameOf).join(', ')} out of their group`
        : `Put ${edit.agentIds.map(nameOf).join(', ')} in the group "${edit.group}"`;
  }
};

interface HeldLine extends LineCandidate {
  id: number;
}

/** The agent ids an edit names. */
const agentsOf = (edit: OrgEdit): Array<number> => {
  if ('agentId' in edit) return [edit.agentId];
  if ('agentIds' in edit) return edit.agentIds;
  if ('from' in edit) return [edit.from, edit.to];
  return [];
};

const sorted = (ids: Iterable<number>): Array<number> => [...ids].sort((a, b) => a - b);

/** A group's name as groups are compared: ignoring case. */
const groupKey = (name: string): string => name.toLowerCase();

/** The shape as stored: each list in ascending order, so two equal charts are equal values. */
const shapeOf = (
  seats: ReadonlySet<number>,
  lines: ReadonlyArray<LineCandidate>,
  owners: ReadonlySet<number>,
  groups: ReadonlyArray<{ name: string; agentIds: Iterable<number> }>,
): OrgShape => ({
  seats: sorted(seats),
  lines: lines
    .map(({ fromSeatId, toSeatId, kind }) => ({ from: fromSeatId, to: toSeatId, kind }))
    .sort((a, b) => a.from - b.from || a.to - b.to || (a.kind < b.kind ? -1 : 1)),
  ownerLines: sorted(owners),
  groups: groups
    .map(({ name, agentIds }) => ({ name, agentIds: sorted(agentIds) }))
    .sort((a, b) => (groupKey(a.name) < groupKey(b.name) ? -1 : 1)),
});

/** A shape with each list in the stored order, wherever it was read from. */
export const orderedShape = (shape: OrgShape): OrgShape =>
  shapeOf(
    new Set(shape.seats),
    shape.lines.map(({ from, to, kind }) => ({ fromSeatId: from, toSeatId: to, kind })),
    new Set(shape.ownerLines),
    shape.groups,
  );

const sameShape = (a: OrgShape, b: OrgShape): boolean =>
  JSON.stringify(orderedShape(a)) === JSON.stringify(orderedShape(b));

// The chart while a request's edits are walked over it, each line with an id of its own.
interface Draft {
  readonly seats: Set<number>;
  readonly owners: Set<number>;
  lines: Array<HeldLine>;
  nextId: number;
  readonly nameOf: NameOf;
  // by groupKey; each seat is in at most one group
  groups: Map<string, { name: string; agentIds: Set<number> }>;
}

// The line by its ends and kind; a consult line in either direction.
const findLine = (
  draft: Draft,
  from: number,
  to: number,
  kind: OrgLineKind,
): HeldLine | undefined =>
  draft.lines.find((l) => l.kind === kind && l.fromSeatId === from && l.toSeatId === to) ??
  (kind === 'consult'
    ? draft.lines.find((l) => l.kind === kind && l.fromSeatId === to && l.toSeatId === from)
    : undefined);

const unseated = (draft: Draft, id: number): string =>
  `${draft.nameOf(id)} has no seat. Add one with an addSeat edit before this one.`;

const missingLine = (draft: Draft, edit: { from: number; to: number; kind: OrgLineKind }): string =>
  `there is no ${edit.kind} line from ${draft.nameOf(edit.from)} to ${draft.nameOf(edit.to)}. view_org shows the lines there are.`;

// Why the line may not be drawn, in the checker's words, or null.
const lineFault = (draft: Draft, line: LineCandidate, changing?: number): string | null => {
  const chart: Chart = {
    seats: [...draft.seats].map((id) => ({ id, name: draft.nameOf(id) })),
    lines: draft.lines,
  };
  const refusal = lineRefusal(chart, line, changing);
  if (refusal === null) return null;
  if (refusal.reason !== 'unknownSeat') return refusal.message;
  return unseated(draft, draft.seats.has(line.fromSeatId) ? line.toSeatId : line.fromSeatId);
};

type SeatEdit = Extract<
  OrgEdit,
  { op: 'addSeat' | 'removeSeat' | 'addOwnerLine' | 'removeOwnerLine' }
>;
type LineEdit = Extract<OrgEdit, { op: 'addLine' | 'removeLine' | 'changeLineKind' }>;

// A seat or a line from the owner, applied to the draft; why it cannot be, or null.
const seatStep = (draft: Draft, edit: SeatEdit): string | null => {
  const name = draft.nameOf(edit.agentId);
  const seated = draft.seats.has(edit.agentId);
  switch (edit.op) {
    case 'addSeat':
      if (seated) return `${name} already has a seat. Leave this edit out.`;
      draft.seats.add(edit.agentId);
      return null;
    case 'removeSeat':
      if (!seated) return `${name} has no seat, so there is none to remove.`;
      draft.seats.delete(edit.agentId);
      draft.owners.delete(edit.agentId);
      for (const group of draft.groups.values()) group.agentIds.delete(edit.agentId);
      draft.lines = draft.lines.filter(
        (l) => l.fromSeatId !== edit.agentId && l.toSeatId !== edit.agentId,
      );
      return null;
    case 'addOwnerLine':
      if (!seated) return unseated(draft, edit.agentId);
      if (draft.owners.has(edit.agentId)) return `${name} has a line from the owner already.`;
      draft.owners.add(edit.agentId);
      return null;
    case 'removeOwnerLine':
    default:
      if (!draft.owners.has(edit.agentId)) {
        return `${name} has no line from the owner, so there is none to remove.`;
      }
      draft.owners.delete(edit.agentId);
      return null;
  }
};

// A line added, removed or changed in kind, applied to the draft; why it cannot be, or null.
const lineStep = (draft: Draft, edit: LineEdit): string | null => {
  if (edit.op === 'addLine') {
    const line = { fromSeatId: edit.from, toSeatId: edit.to, kind: edit.kind };
    const fault = lineFault(draft, line);
    if (fault === null) draft.lines.push({ id: draft.nextId++, ...line });
    return fault;
  }
  const held = findLine(draft, edit.from, edit.to, edit.kind);
  if (held === undefined) return missingLine(draft, edit);
  if (edit.op === 'removeLine') {
    draft.lines = draft.lines.filter((l) => l.id !== held.id);
    return null;
  }
  if (edit.newKind === edit.kind) {
    return `the line is a ${edit.kind} line already, so this changes nothing.`;
  }
  const changed = { fromSeatId: held.fromSeatId, toSeatId: held.toSeatId, kind: edit.newKind };
  const fault = lineFault(draft, changed, held.id);
  if (fault === null) held.kind = edit.newKind;
  return fault;
};

type GroupEdit = Extract<
  OrgEdit,
  { op: 'addGroup' | 'renameGroup' | 'removeGroup' | 'assignSeatsToGroup' }
>;

// Names the groups there are: view_org does not show groups, so this refusal is how a proposing
// agent learns the names it can use.
const missingGroup = (draft: Draft, name: string): string => {
  const held = [...draft.groups.values()].map((group) => `"${group.name}"`);
  return `there is no group "${name}". Add it with an addGroup edit before this one. ${
    held.length === 0 ? 'There are no groups.' : `The groups are ${held.join(', ')}.`
  }`;
};

// A group added, renamed, removed, or seats put in one, applied to the draft; why it cannot be, or null.
const groupStep = (draft: Draft, edit: GroupEdit): string | null => {
  switch (edit.op) {
    case 'addGroup':
      if (draft.groups.has(groupKey(edit.name))) {
        return `a group named "${edit.name}" exists already (names are compared ignoring case).`;
      }
      draft.groups.set(groupKey(edit.name), { name: edit.name, agentIds: new Set() });
      return null;
    case 'renameGroup': {
      const held = draft.groups.get(groupKey(edit.name));
      if (held === undefined) return missingGroup(draft, edit.name);
      const taken = draft.groups.has(groupKey(edit.newName));
      if (taken && groupKey(edit.newName) !== groupKey(edit.name)) {
        return `a group named "${edit.newName}" exists already (names are compared ignoring case).`;
      }
      if (held.name === edit.newName) {
        return `the group is named "${edit.name}" already, so this changes nothing.`;
      }
      draft.groups.delete(groupKey(edit.name));
      draft.groups.set(groupKey(edit.newName), { ...held, name: edit.newName });
      return null;
    }
    case 'removeGroup':
      if (!draft.groups.delete(groupKey(edit.name))) return missingGroup(draft, edit.name);
      return null;
    case 'assignSeatsToGroup':
    default: {
      const target = edit.group === null ? undefined : draft.groups.get(groupKey(edit.group));
      if (edit.group !== null && target === undefined) return missingGroup(draft, edit.group);
      const unseatedId = edit.agentIds.find((id) => !draft.seats.has(id));
      if (unseatedId !== undefined) return unseated(draft, unseatedId);
      for (const group of draft.groups.values()) {
        for (const id of edit.agentIds) group.agentIds.delete(id);
      }
      for (const id of edit.agentIds) target?.agentIds.add(id);
      return null;
    }
  }
};

const isGroupEdit = (edit: OrgEdit): edit is GroupEdit =>
  edit.op === 'addGroup' ||
  edit.op === 'renameGroup' ||
  edit.op === 'removeGroup' ||
  edit.op === 'assignSeatsToGroup';

const isLineEdit = (edit: OrgEdit): edit is LineEdit =>
  edit.op === 'addLine' || edit.op === 'removeLine' || edit.op === 'changeLineKind';

/**
 * The chart after `edits`, or the first refusal. `agents` is every agent of the owner's, by id,
 * with its name.
 */
export const applyChartEdits = (
  shape: OrgShape,
  edits: ReadonlyArray<OrgEdit>,
  agents: ReadonlyMap<number, string>,
): { shape: OrgShape } | { refusal: string } => {
  const draft: Draft = {
    seats: new Set(shape.seats),
    owners: new Set(shape.ownerLines),
    lines: shape.lines.map(({ from, to, kind }, index) => ({
      id: index + 1,
      fromSeatId: from,
      toSeatId: to,
      kind,
    })),
    nextId: shape.lines.length + 1,
    nameOf: (id) => agents.get(id) ?? `agent ${id}`,
    groups: new Map(
      shape.groups.map(({ name, agentIds }) => [
        groupKey(name),
        { name, agentIds: new Set(agentIds) },
      ]),
    ),
  };
  for (const [index, edit] of edits.entries()) {
    const stranger = agentsOf(edit).find((id) => !agents.has(id));
    const step = (): string | null => {
      if (isLineEdit(edit)) return lineStep(draft, edit);
      if (isGroupEdit(edit)) return groupStep(draft, edit);
      return seatStep(draft, edit);
    };
    const fault =
      stranger === undefined
        ? step()
        : `agent ${stranger} is not one of the owner's agents. read_agent lists them with their ids.`;
    if (fault !== null) {
      return {
        refusal: `Edit ${index + 1} (${editSentence(edit, draft.nameOf, 'the owner')}): ${fault}`,
      };
    }
  }
  const after = shapeOf(draft.seats, draft.lines, draft.owners, [...draft.groups.values()]);
  if (sameShape(after, shape)) {
    return {
      refusal:
        'These edits change nothing: the chart after them is the chart as it is now. Leave out the edits that undo each other.',
    };
  }
  return { shape: after };
};

/** A pair of agents: who leads whom, or two that consult each other (lower id first). */
export interface AgentPair {
  readonly from: number;
  readonly to: number;
}

export interface ToolChange {
  readonly agentId: number;
  readonly gained: ReadonlyArray<HubToolName>;
  readonly lost: ReadonlyArray<HubToolName>;
}

/** What an org change does, worked out from the chart before and after it. */
export interface OrgEffect {
  readonly seatsAdded: ReadonlyArray<number>;
  readonly seatsRemoved: ReadonlyArray<number>;
  readonly dispatchGained: ReadonlyArray<AgentPair>;
  readonly dispatchLost: ReadonlyArray<AgentPair>;
  readonly consultGained: ReadonlyArray<AgentPair>;
  readonly consultLost: ReadonlyArray<AgentPair>;
  readonly observeGained: ReadonlyArray<AgentPair>;
  readonly observeLost: ReadonlyArray<AgentPair>;
  /** Seated after, led by a delegate line before and by none after. */
  readonly leaderless: ReadonlyArray<number>;
  /** Seated after and attached to nothing, but not left so before (a new seat counts). */
  readonly unattached: ReadonlyArray<number>;
  /** Per agent, in seat order, the hub tools its lines grant that change. */
  readonly tools: ReadonlyArray<ToolChange>;
}

const pairKey = ({ from, to }: AgentPair): string => `${from}>${to}`;

const pairsOf = (shape: OrgShape, kind: OrgLineKind): Array<AgentPair> => {
  const pairs = shape.lines
    .filter((line) => line.kind === kind)
    .map(({ from, to }) =>
      kind === 'consult' && to < from ? { from: to, to: from } : { from, to },
    );
  return [...new Map(pairs.map((pair) => [pairKey(pair), pair])).values()];
};

const minus = (a: ReadonlyArray<AgentPair>, b: ReadonlyArray<AgentPair>): Array<AgentPair> => {
  const held = new Set(b.map(pairKey));
  return a.filter((pair) => !held.has(pairKey(pair)));
};

const candidates = (shape: OrgShape): Array<LineCandidate> =>
  shape.lines.map(({ from, to, kind }) => ({ fromSeatId: from, toSeatId: to, kind }));

export const orgEffectOf = (before: OrgShape, after: OrgShape): OrgEffect => {
  const [delegateBefore, delegateAfter] = [pairsOf(before, 'delegate'), pairsOf(after, 'delegate')];
  const [consultBefore, consultAfter] = [pairsOf(before, 'consult'), pairsOf(after, 'consult')];
  const [observeBefore, observeAfter] = [pairsOf(before, 'observe'), pairsOf(after, 'observe')];
  const ledBefore = new Set(delegateBefore.map((pair) => pair.to));
  const ledAfter = new Set(delegateAfter.map((pair) => pair.to));
  const ownerOf = (shape: OrgShape): Array<{ seatId: number }> =>
    shape.ownerLines.map((seatId) => ({ seatId }));
  const looseBefore = unattachedIds(before.seats, candidates(before), ownerOf(before));
  const looseAfter = unattachedIds(after.seats, candidates(after), ownerOf(after));
  const seatedBefore = new Set(before.seats);
  const tools = sorted(new Set([...before.seats, ...after.seats])).flatMap((agentId) => {
    const was = new Set(toolsGrantedByLines(candidates(before), agentId));
    const now = new Set(toolsGrantedByLines(candidates(after), agentId));
    const gained = [...now].filter((tool) => !was.has(tool));
    const lost = [...was].filter((tool) => !now.has(tool));
    return gained.length === 0 && lost.length === 0 ? [] : [{ agentId, gained, lost }];
  });
  return {
    seatsAdded: after.seats.filter((id) => !seatedBefore.has(id)),
    seatsRemoved: before.seats.filter((id) => !after.seats.includes(id)),
    dispatchGained: minus(delegateAfter, delegateBefore),
    dispatchLost: minus(delegateBefore, delegateAfter),
    consultGained: minus(consultAfter, consultBefore),
    consultLost: minus(consultBefore, consultAfter),
    observeGained: minus(observeAfter, observeBefore),
    observeLost: minus(observeBefore, observeAfter),
    leaderless: after.seats.filter((id) => ledBefore.has(id) && !ledAfter.has(id)),
    unattached: after.seats.filter(
      (id) => looseAfter.has(id) && (!seatedBefore.has(id) || !looseBefore.has(id)),
    ),
    tools,
  };
};
