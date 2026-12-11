import { hubTools } from '../validation/Claude';
import type { HubToolName } from '../validation/Claude';
import type { OrgLineKind } from '../validation/Org';

/*
 * Whether a line may be drawn in an org chart (shared/validation/Org.ts), and if not, why, in words
 * an editor can show as they are. Pure, so the server checks every line write with it against the
 * chart it holds locked (server/modules/org/org.ts), and an editor can run the same check before it
 * asks.
 *
 * A seat may have any number of leaders (delegate lines in), so the delegate lines form a layered
 * hierarchy, not a tree. A seat's level is 1 plus the length of the longest chain of delegate lines
 * above it: a seat with no leader is level 1. Owner lines are not in the chart and never count.
 *
 * The checks, in the order they are made, so a line breaking several rules gets the reason that
 * matters most:
 *  1. unknownSeat   an end is not a seat of this chart (another user's seat included)
 *  2. self          both ends are one seat
 *  3. duplicate     the same line (same ends, same kind) exists
 *  Consult and observe lines stop here: they may run in any direction and form any loop.
 *  4. upward        the target already delegates directly to the source
 *  5. loop          the target already reaches the source down a longer chain of delegate lines
 *  6. level         the target's level is the same as or above the source's, unless both are level 1
 *                   or the target is a seat on its own (no delegate line in or out), which any
 *                   seat may take as its first line
 *
 * Rule 6 alone refuses every line 4 and 5 refuse (a seat below another always has a higher level);
 * 4 and 5 come first because they name the chain the line would break. A line that passes 6 with
 * the target below the source leaves the target's level as it was (the source's level plus one is
 * at most the target's), so a new leader never moves that seat, or anything under it, down a level.
 * The level-1 exception is the one line that does: two seats with no leader, and the target and
 * everything under it go one level down. A seat on its own is level 1 too, so without the
 * exception for it no lead could take a new seat under it. A line being changed is judged without
 * its own old self, so it counts neither in the chains nor in the levels.
 */

export const LINE_KIND_NOUN: Readonly<Record<OrgLineKind, string>> = {
  delegate: 'a delegate line',
  consult: 'a consult line',
  observe: 'an observe line',
};

export const LINE_KIND_ARROW: Readonly<Record<OrgLineKind, string>> = {
  delegate: '→',
  consult: '↔',
  observe: '→',
};

export interface ChartSeat {
  id: number;
  // what the messages call the seat: its agent's name
  name: string;
}

export interface ChartLine {
  id: number;
  fromSeatId: number;
  toSeatId: number;
  kind: OrgLineKind;
}

export interface Chart {
  seats: Array<ChartSeat>;
  lines: Array<ChartLine>;
}

export interface LineCandidate {
  fromSeatId: number;
  toSeatId: number;
  kind: OrgLineKind;
}

export const lineRefusalReasons = [
  'unknownSeat',
  'self',
  'duplicate',
  'upward',
  'loop',
  'level',
] as const;

export type LineRefusalReason = (typeof lineRefusalReasons)[number];

export interface LineRefusal {
  reason: LineRefusalReason;
  message: string;
}

// "A", "A and B", "A, B and C"
const listed = (names: Array<string>): string =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

// One shortest chain of delegate lines from `start` down to `goal`, both ends included, or null when
// `goal` is not below `start`. Breadth first, with a seen set, so a loop already in the data ends
// the walk.
const chainDown = (
  below: Map<number, Array<number>>,
  start: number,
  goal: number,
): Array<number> | null => {
  const cameFrom = new Map<number, number>();
  const seen = new Set<number>([start]);
  const queue = [start];
  // for...of over an array visits the seats pushed onto it during the loop
  for (const seat of queue) {
    for (const next of below.get(seat) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      cameFrom.set(next, seat);
      if (next === goal) {
        const chain = [goal];
        for (let at = cameFrom.get(goal); at !== undefined; at = cameFrom.get(at)) chain.push(at);
        return chain.reverse();
      }
      queue.push(next);
    }
  }
  return null;
};

// A seat's level: 1 plus the longest chain of delegate lines above it. Depth first and memoised;
// a seat already on the walk counts as nothing, so a loop already in the data cannot hang it.
export const levelOf = (
  above: Map<number, Array<number>>,
  seat: number,
  memo = new Map<number, number>(),
  walking = new Set<number>(),
): number => {
  const known = memo.get(seat);
  if (known !== undefined) return known;
  if (walking.has(seat)) return 0;
  walking.add(seat);
  let highest = 0;
  for (const leader of above.get(seat) ?? []) {
    highest = Math.max(highest, levelOf(above, leader, memo, walking));
  }
  walking.delete(seat);
  memo.set(seat, highest + 1);
  return highest + 1;
};

const push = (map: Map<number, Array<number>>, key: number, value: number): void => {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
};

/*
 * The refusal for `line`, or null when it may be drawn. `changing` is the id of a line being
 * changed (a PATCH): it is left out of the chart, so a line is never refused because of its own old
 * self.
 */
export const lineRefusal = (
  chart: Chart,
  line: LineCandidate,
  changing?: number,
): LineRefusal | null => {
  const names = new Map(chart.seats.map((seat) => [seat.id, seat.name]));
  const from = names.get(line.fromSeatId);
  const to = names.get(line.toSeatId);
  if (from === undefined || to === undefined) {
    return { reason: 'unknownSeat', message: 'No such seat' };
  }
  if (line.fromSeatId === line.toSeatId) {
    return { reason: 'self', message: `A line cannot run from ${from} to itself.` };
  }
  const others = chart.lines.filter((existing) => existing.id !== changing);
  if (
    others.some(
      (existing) =>
        existing.fromSeatId === line.fromSeatId &&
        existing.toSeatId === line.toSeatId &&
        existing.kind === line.kind,
    )
  ) {
    return {
      reason: 'duplicate',
      message: `${from} already has ${LINE_KIND_NOUN[line.kind]} to ${to}.`,
    };
  }
  if (line.kind !== 'delegate') return null;

  // each seat's delegate lines out (the seats it leads) and in (its leaders)
  const below = new Map<number, Array<number>>();
  const above = new Map<number, Array<number>>();
  for (const existing of others) {
    if (existing.kind !== 'delegate') continue;
    push(below, existing.fromSeatId, existing.toSeatId);
    push(above, existing.toSeatId, existing.fromSeatId);
  }
  if (below.get(line.toSeatId)?.includes(line.fromSeatId) === true) {
    return {
      reason: 'upward',
      message: `${to} already delegates to ${from}. A line back would point up the chain.`,
    };
  }
  const chain = chainDown(below, line.toSeatId, line.fromSeatId);
  if (chain !== null) {
    const through = chain.slice(1, -1).map((seat) => names.get(seat) ?? `seat ${seat}`);
    return {
      reason: 'loop',
      message: `${to} already delegates down to ${from}, through ${listed(through)}. A line back would make a loop.`,
    };
  }
  const memo = new Map<number, number>();
  const source = levelOf(above, line.fromSeatId, memo);
  const target = levelOf(above, line.toSeatId, memo);
  const alone = !above.has(line.toSeatId) && !below.has(line.toSeatId);
  if (target <= source && !(source === 1 && target === 1) && !alone) {
    return {
      reason: 'level',
      message: `${to} sits at level ${target}, the same as or higher than ${from} at level ${source}. A seat can lead only seats below its own level.`,
    };
  }
  return null;
};

/*
 * The hub tools a seat's own lines grant (org/reach.ts grantedHubTools reads through this, and so
 * does the Inbox's account of what an org change does): a delegate line out grants the dispatcher's
 * tools, a delegate line in grants ask_agent, a consult line at either end grants consult_agent, an
 * observe line out grants suggest (an observe line in grants nothing), and
 * a seat with several kinds of line gets their union. In hubTools order; none for no lines.
 */
export const DISPATCHER_TOOLS: ReadonlyArray<HubToolName> = [
  'mcp__hub__dispatch_agent',
  'mcp__hub__list_agents',
  'mcp__hub__wait_for_agents',
  'mcp__hub__agent_status',
  'mcp__hub__kill_agent',
  'mcp__hub__stop_agent',
  'mcp__hub__pause_agent',
  'mcp__hub__resume_agent',
  'mcp__hub__answer_agent',
];

export const toolsGrantedByLines = (
  lines: ReadonlyArray<LineCandidate>,
  seatId: number,
): Array<HubToolName> => {
  const own = lines.filter((line) => line.fromSeatId === seatId || line.toSeatId === seatId);
  const leads = own.some((line) => line.kind === 'delegate' && line.fromSeatId === seatId);
  const led = own.some((line) => line.kind === 'delegate' && line.toSeatId === seatId);
  const consults = own.some((line) => line.kind === 'consult');
  const observes = own.some((line) => line.kind === 'observe' && line.fromSeatId === seatId);
  const granted = new Set<HubToolName>([
    ...(leads ? DISPATCHER_TOOLS : []),
    ...(led ? ['mcp__hub__ask_agent' as const] : []),
    ...(consults ? ['mcp__hub__consult_agent' as const] : []),
    ...(observes ? ['mcp__hub__suggest' as const] : []),
  ]);
  return hubTools.filter((name) => granted.has(name));
};

/**
 * The seats among `seatIds` with no delegate line in or out and no line from the owner: attached to
 * nothing. A consult line attaches nothing. The editor's rule, and the Inbox's for an org change.
 */
export const unattachedIds = (
  seatIds: ReadonlyArray<number>,
  lines: ReadonlyArray<LineCandidate>,
  ownerLines: ReadonlyArray<{ readonly seatId: number }>,
): Set<number> => {
  const attached = new Set<number>(ownerLines.map((line) => line.seatId));
  for (const line of lines) {
    if (line.kind === 'delegate') {
      attached.add(line.fromSeatId);
      attached.add(line.toSeatId);
    }
  }
  return new Set(seatIds.filter((id) => !attached.has(id)));
};
