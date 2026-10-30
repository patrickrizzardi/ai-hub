import type { OrgLineKind } from '../validation/Org';

/*
 * Whether a line may be drawn in an org chart (shared/validation/Org.ts), and if not, why, in words
 * an editor can show as they are. Pure, so the server checks every line write with it against the
 * chart it holds locked (server/modules/org/org.ts), and an editor can run the same check before it
 * asks.
 *
 * The checks, in the order they are made, so a line breaking several rules gets the reason that
 * matters most:
 *  1. unknownSeat   an end is not a seat of this chart (another user's seat included)
 *  2. self          both ends are one seat
 *  3. duplicate     the same line (same ends, same kind) exists
 *  Consult lines stop here: they may run in any direction and form any loop.
 *  4. upward        the target already delegates to the source; the line would point back up it
 *  5. loop          the target is further above the source; the line would close a loop
 *  6. secondParent  the target already has a delegate line into it
 *
 * In a chart where every seat has at most one delegate parent, a new delegate line closes a loop
 * exactly when its target is above its source, so 4 and 5 are the whole loop check, and 4 runs
 * before 6 so that a line pointing back up names the direction, not the parent it would add.
 */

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
  'secondParent',
] as const;

export type LineRefusalReason = (typeof lineRefusalReasons)[number];

export interface LineRefusal {
  reason: LineRefusalReason;
  message: string;
}

/*
 * The refusal for `line`, or null when it may be drawn. `replacing` is the id of a line being
 * changed: it is left out of the chart, so a line is never refused because of its own old self.
 */
export const lineRefusal = (
  chart: Chart,
  line: LineCandidate,
  replacing?: number,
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
  const others = chart.lines.filter((existing) => existing.id !== replacing);
  if (
    others.some(
      (existing) =>
        existing.fromSeatId === line.fromSeatId &&
        existing.toSeatId === line.toSeatId &&
        existing.kind === line.kind,
    )
  ) {
    return { reason: 'duplicate', message: `${from} already has a ${line.kind} line to ${to}.` };
  }
  if (line.kind === 'consult') return null;

  const parentOf = new Map<number, number>();
  for (const existing of others) {
    if (existing.kind === 'delegate') parentOf.set(existing.toSeatId, existing.fromSeatId);
  }
  // The seats above the source, nearest first. The seen set ends the walk on a loop already in
  // the data (one written by hand), instead of walking it forever.
  const above: Array<number> = [];
  const seen = new Set<number>([line.fromSeatId]);
  for (let seat = parentOf.get(line.fromSeatId); seat !== undefined && !seen.has(seat);) {
    above.push(seat);
    seen.add(seat);
    seat = parentOf.get(seat);
  }
  const height = above.indexOf(line.toSeatId);
  if (height === 0) {
    return {
      reason: 'upward',
      message: `A delegate line runs down only: ${to} already delegates to ${from}, so ${from} cannot delegate to it.`,
    };
  }
  if (height > 0) {
    const path = [...above.slice(0, height + 1)]
      .reverse()
      .map((seat) => names.get(seat) ?? `seat ${seat}`);
    return {
      reason: 'loop',
      message: `This delegate line would make a loop: ${to} is above ${from} (${[...path, from].join(' → ')}).`,
    };
  }
  const parent = parentOf.get(line.toSeatId);
  if (parent !== undefined) {
    return {
      reason: 'secondParent',
      message: `${to} already takes work from ${names.get(parent) ?? `seat ${parent}`}, and a seat has one delegate line into it. Remove that line first.`,
    };
  }
  return null;
};
