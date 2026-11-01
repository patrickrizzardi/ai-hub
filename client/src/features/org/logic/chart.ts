import type { Chart, LineRefusalReason } from '@shared/utils/orgChart';
import { lineRefusal } from '@shared/utils/orgChart';
import type { OrgLineKind } from '@shared/validation/Org';

import type { Box, LineSpec, Scene } from '@/components/canvas/routing';
import { routeScene } from '@/components/canvas/routing';

/*
 * The org chart as a drawing: where each seat sits, the scene its lines route through, and whether
 * a line or a move may be made. Pure, so the rules the editor refuses on are checked without a
 * screen. The ownership rules (loops, lines back up a chain, duplicates) come from the shared checker
 * the server runs on every write (shared/utils/orgChart.ts); what is added here is what only a
 * drawing has: seats keep room between them, and every line must still have a clear path after the
 * edit. Where a seat sits decides nothing about which way a delegate line may point: one to a seat
 * beside or above its delegator is routed round the outside of the chart (components/canvas/routing.ts).
 * A delegate line onto a seat that already has a delegator replaces that seat's old line.
 *
 * A line from the owner (an owner line) is drawn like a delegate line but is not one: it changes
 * only what the seat's agent is told, so it takes no part in the delegator, loop, depth or reach
 * rules. It does count as a line that attaches a seat.
 */

export const SEAT_W = 144;
export const SEAT_H = 56;
/** Seats keep this much air between them. */
const SEAT_AIR = 16;

/** The owner on the canvas: not a seat, so it has no row and no id. It is where owner lines start. */
export const OWNER = 'owner';

/** One end of a line being drawn: a seat's id, or the owner (the start of an owner line only). */
export type LineEnd = number | typeof OWNER;

/** What the owner is called when the account has no name. */
export const ownerLabel = (ownerName: string): string =>
  ownerName.trim() === '' ? 'You' : ownerName;

export const snap8 = (value: number): number => Math.round(value / 8) * 8;

export interface DrawnSeat {
  readonly id: number;
  /** The seat's agent's name. */
  readonly name: string;
  readonly x: number;
  readonly y: number;
}

export interface DrawnLine {
  readonly id: number;
  readonly fromSeatId: number;
  readonly toSeatId: number;
  readonly kind: OrgLineKind;
}

/** A line from the owner to a seat. */
export interface DrawnOwnerLine {
  readonly id: number;
  readonly seatId: number;
}

/** What the router and the legality checks read: seats placed on the canvas, and the lines. */
export interface Drawing {
  readonly seats: ReadonlyArray<DrawnSeat>;
  readonly lines: ReadonlyArray<DrawnLine>;
  readonly ownerLines: ReadonlyArray<DrawnOwnerLine>;
}

export const seatKey = (id: number): string => String(id);
export const lineKey = (id: number): string => `l${id}`;
/** Owner lines have ids of their own, so their scene key never meets a seat line's. */
export const ownerLineKey = (id: number): string => `o${id}`;

/* ---------- where seats sit ---------- */

interface Unplaced {
  readonly id: number;
  readonly x: number | null;
  readonly y: number | null;
}

const parentsOf = (lines: ReadonlyArray<DrawnLine>): Map<number, number> =>
  new Map(
    lines
      .filter((line) => line.kind === 'delegate')
      .map((line) => [line.toSeatId, line.fromSeatId]),
  );

/** How many delegate lines lie above a seat; a loop already in the data ends the walk. */
const depthOf = (id: number, parents: ReadonlyMap<number, number>): number => {
  const seen = new Set<number>([id]);
  let depth = 0;
  for (let at = parents.get(id); at !== undefined && !seen.has(at); at = parents.get(at)) {
    seen.add(at);
    depth += 1;
  }
  return depth;
};

/** How many levels deep the chart goes: the longest chain of delegate lines counted in seats, an unattached seat counting one. */
export const chartDepth = (
  seatIds: ReadonlyArray<number>,
  lines: ReadonlyArray<DrawnLine>,
): number => {
  const parents = parentsOf(lines);
  return seatIds.reduce((deepest, id) => Math.max(deepest, depthOf(id, parents) + 1), 0);
};

/** The seats with no delegate line in or out and no line from the owner: attached to nothing. */
export const unattachedIds = (
  seatIds: ReadonlyArray<number>,
  lines: ReadonlyArray<DrawnLine>,
  ownerLines: ReadonlyArray<DrawnOwnerLine>,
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

/** The seats that lose their last line when the seats `removed` and every line to or from them go. */
export const unattachedByRemoving = (
  drawing: Drawing,
  removed: ReadonlyArray<number>,
): Set<number> => {
  const gone = new Set(removed);
  const ids = drawing.seats.map((seat) => seat.id).filter((id) => !gone.has(id));
  const before = unattachedIds(ids, drawing.lines, drawing.ownerLines);
  const after = unattachedIds(
    ids,
    drawing.lines.filter((line) => !gone.has(line.fromSeatId) && !gone.has(line.toSeatId)),
    drawing.ownerLines.filter((line) => !gone.has(line.seatId)),
  );
  return new Set([...after].filter((id) => !before.has(id)));
};

const overlapsAny = (boxes: ReadonlyArray<Box>, x: number, y: number): boolean =>
  boxes.some(
    (b) =>
      x < b.x + b.w + SEAT_AIR &&
      x + SEAT_W + SEAT_AIR > b.x &&
      y < b.y + b.h + SEAT_AIR &&
      y + SEAT_H + SEAT_AIR > b.y,
  );

const COLUMN = 176;
const ROW = 136;

/**
 * Every seat's position: the one the editor saved, or for a seat never placed (one made through the
 * API) a row for its depth under its delegator, moved right until it clears the seats already
 * there. The same chart always lays out the same way.
 */
export const placeSeats = (
  seats: ReadonlyArray<Unplaced>,
  lines: ReadonlyArray<DrawnLine>,
): Map<number, { x: number; y: number }> => {
  const placed = new Map<number, { x: number; y: number }>();
  const taken: Array<Box> = [];
  for (const seat of seats) {
    if (seat.x !== null && seat.y !== null) {
      placed.set(seat.id, { x: seat.x, y: seat.y });
      taken.push({ x: seat.x, y: seat.y, w: SEAT_W, h: SEAT_H });
    }
  }
  const parents = parentsOf(lines);
  const loose = seats
    .filter((seat) => !placed.has(seat.id))
    .map((seat) => ({ id: seat.id, depth: depthOf(seat.id, parents) }))
    .sort((a, b) => a.depth - b.depth || a.id - b.id);
  let column = 0;
  for (const seat of loose) {
    const parent = placed.get(parents.get(seat.id) ?? -1);
    const y = snap8(56 + (seat.depth + 1) * ROW);
    let x = snap8(parent === undefined ? 40 + column * COLUMN : parent.x);
    column += 1;
    while (overlapsAny(taken, x, y)) {
      x += COLUMN;
    }
    placed.set(seat.id, { x, y });
    taken.push({ x, y, w: SEAT_W, h: SEAT_H });
  }
  return placed;
};

/**
 * The owner's box: a landmark centred over the seats and one gap above the highest, so no seat sits
 * on it. Owner lines leave its bottom edge.
 */
export const ownerBox = (seats: ReadonlyArray<DrawnSeat>): Box => {
  if (seats.length === 0) {
    return { x: 0, y: 0, w: SEAT_W, h: SEAT_H };
  }
  const left = Math.min(...seats.map((seat) => seat.x));
  const right = Math.max(...seats.map((seat) => seat.x + SEAT_W));
  const highest = Math.min(...seats.map((seat) => seat.y));
  return {
    x: snap8((left + right) / 2 - SEAT_W / 2),
    y: snap8(highest - SEAT_H - 80),
    w: SEAT_W,
    h: SEAT_H,
  };
};

/* ---------- the scene lines route through ---------- */

export interface DrawingScene {
  readonly scene: Scene;
  /** Faults in words: a line with no path, two seats too close. Empty when the drawing is sound. */
  readonly errors: ReadonlyArray<string>;
  /** Seat keys that sit in a fault, for the red outline while one is dragged. */
  readonly bad: ReadonlySet<string>;
}

export const sceneOf = (drawing: Drawing): DrawingScene => {
  const names = new Map<string, string>([[OWNER, 'You']]);
  const boxes: Record<string, Box> = { [OWNER]: ownerBox(drawing.seats) };
  for (const seat of drawing.seats) {
    names.set(seatKey(seat.id), seat.name);
    boxes[seatKey(seat.id)] = { x: seat.x, y: seat.y, w: SEAT_W, h: SEAT_H };
  }
  const nameOf = (key: string): string => names.get(key) ?? key;
  const delegates: Array<LineSpec> = [
    ...drawing.ownerLines.map((line) => ({
      id: ownerLineKey(line.id),
      from: OWNER,
      to: seatKey(line.seatId),
    })),
    ...drawing.lines
      .filter((line) => line.kind === 'delegate')
      .map((line) => ({
        id: lineKey(line.id),
        from: seatKey(line.fromSeatId),
        to: seatKey(line.toSeatId),
      })),
  ];
  const consults: Array<LineSpec> = drawing.lines
    .filter((line) => line.kind === 'consult')
    .map((line) => ({
      id: lineKey(line.id),
      from: seatKey(line.fromSeatId),
      to: seatKey(line.toSeatId),
    }));

  const errors: Array<string> = [];
  const bad = new Set<string>();
  const seatBoxes = drawing.seats.map((seat) => ({
    seat,
    box: { x: seat.x, y: seat.y, w: SEAT_W, h: SEAT_H },
  }));
  seatBoxes.forEach(({ seat: a, box: boxA }, i) => {
    for (const { seat: b, box: boxB } of seatBoxes.slice(i + 1)) {
      const touching =
        boxA.x < boxB.x + boxB.w + SEAT_AIR &&
        boxA.x + boxA.w + SEAT_AIR > boxB.x &&
        boxA.y < boxB.y + boxB.h + SEAT_AIR &&
        boxA.y + boxA.h + SEAT_AIR > boxB.y;
      if (touching) {
        bad.add(seatKey(a.id));
        bad.add(seatKey(b.id));
        errors.push(
          `${a.name} and ${b.name} would overlap. Seats need a little room between them.`,
        );
      }
    }
  });
  const scene = routeScene(boxes, { delegates, consults }, nameOf);
  for (const line of scene.lines) {
    if (line.err !== undefined) {
      bad.add(line.from);
      bad.add(line.to);
    }
  }
  return { scene, errors: [...errors, ...scene.errors], bad };
};

/**
 * The faults an edit adds: those in `after` that `before` did not already have. A line the edit
 * leaves needing a detour round the chart counts as a fault: your own drags and draws are refused
 * rather than detoured (decided by Patrick), while lines the chart already had keep their detours.
 * Errors and detours are compared each against their own kind: they share their wording, so a line
 * that detoured before and has no path at all after is still a new error, and refused.
 */
export const faultsAdded = (before: DrawingScene, after: DrawingScene): Array<string> => {
  const hadErrors = new Set(before.errors);
  const hadDetours = new Set([...before.errors, ...before.scene.detours]);
  return [
    ...after.errors.filter((error) => !hadErrors.has(error)),
    ...after.scene.detours.filter((detour) => !hadDetours.has(detour)),
  ];
};

/* ---------- may this line be drawn ---------- */

export type LineVerdict =
  | { readonly ok: true; readonly message: string }
  | {
      readonly ok: false;
      readonly title: string;
      readonly message: string;
      /** The refusal is about direction, so a consult line (any direction) is the offer instead. */
      readonly offerConsult: boolean;
    };

export interface Candidate {
  readonly from: LineEnd;
  readonly to: LineEnd;
  readonly kind: OrgLineKind;
}

const refusalTitles: Record<LineRefusalReason, string> = {
  unknownSeat: 'No such seat',
  self: 'Same seat',
  duplicate: 'Already there',
  upward: 'Points up',
  loop: 'Makes a loop',
};

const refuse = (title: string, message: string, offerConsult = false): LineVerdict => ({
  ok: false,
  title,
  message,
  offerConsult,
});

const withReason = (reason: LineRefusalReason): boolean => reason === 'upward' || reason === 'loop';

/* Whether the drawing, with `draft` added, has a fault it did not have before. */
const pathFault = (drawing: Drawing, draft: Drawing): LineVerdict | null => {
  const [first] = faultsAdded(sceneOf(drawing), sceneOf(draft));
  return first === undefined ? null : refuse('No clear path', first);
};

/**
 * A line from the owner to `to`: a seat has at most one, and it is never a delegator, so only the
 * duplicate and the routing can refuse it.
 */
const checkOwnerLine = (drawing: Drawing, to: number, route: boolean): LineVerdict => {
  const target = drawing.seats.find((seat) => seat.id === to);
  if (target === undefined) {
    return refuse(refusalTitles.unknownSeat, 'No such seat');
  }
  if (drawing.ownerLines.some((line) => line.seatId === to)) {
    return refuse(refusalTitles.duplicate, `${target.name} already reports to you.`);
  }
  if (route) {
    const fault = pathFault(drawing, {
      ...drawing,
      ownerLines: [...drawing.ownerLines, { id: -1, seatId: to }],
    });
    if (fault !== null) {
      return fault;
    }
  }
  return {
    ok: true,
    message: `Release to make ${target.name} report to you. It keeps any delegate line it has from another seat.`,
  };
};

/** The delegate line that a new delegate line onto `to` would replace, if the seat has one. */
export const replacedBy = (drawing: Drawing, candidate: Candidate): DrawnLine | undefined =>
  candidate.kind === 'delegate'
    ? drawing.lines.find((line) => line.kind === 'delegate' && line.toSeatId === candidate.to)
    : undefined;

/**
 * Whether `candidate` may be drawn now, and if not why, in words to show as they are. In order: the
 * owner's rules (a line from the owner is an owner line; none may end on the owner or be a consult),
 * the shared chart rules, then (unless `route` is off, for a cheap pass over many seats) whether
 * every line still has a path with it in the chart, the line it replaces gone.
 */
export const checkLine = (
  drawing: Drawing,
  candidate: Candidate,
  { route = true }: { route?: boolean } = {},
): LineVerdict => {
  const { from, to, kind } = candidate;
  if (kind === 'consult' && (from === OWNER || to === OWNER)) {
    return refuse('Not an agent', 'You are not an agent. A consult line connects two agent seats.');
  }
  if (to === OWNER) {
    return refuse('Points up', 'You are the top of the chart. A seat cannot delegate to you.');
  }
  if (from === OWNER) {
    return checkOwnerLine(drawing, to, route);
  }
  const names = new Map(drawing.seats.map((seat) => [seat.id, seat.name]));
  const nameOf = (id: number): string => names.get(id) ?? `seat ${id}`;
  const chart: Chart = {
    seats: drawing.seats.map((seat) => ({ id: seat.id, name: seat.name })),
    lines: drawing.lines.map(({ id, fromSeatId, toSeatId, kind: lineKind }) => ({
      id,
      fromSeatId,
      toSeatId,
      kind: lineKind,
    })),
  };
  const refusal = lineRefusal(chart, { fromSeatId: from, toSeatId: to, kind });
  if (refusal !== null) {
    return refuse(refusalTitles[refusal.reason], refusal.message, withReason(refusal.reason));
  }
  const replaced = replacedBy(drawing, candidate);
  if (route) {
    const fault = pathFault(drawing, {
      ...drawing,
      lines: [
        ...drawing.lines.filter((line) => line !== replaced),
        { id: -1, fromSeatId: from, toSeatId: to, kind },
      ],
    });
    if (fault !== null) {
      return fault;
    }
  }
  if (kind === 'consult') {
    return {
      ok: true,
      message: `Release to let ${nameOf(from)} consult ${nameOf(to)}. A consult line can point any way.`,
    };
  }
  return {
    ok: true,
    message:
      replaced === undefined
        ? `Release to delegate to ${nameOf(to)}.`
        : `Release to delegate to ${nameOf(to)}. It replaces ${nameOf(replaced.fromSeatId)} → ${nameOf(to)}.`,
  };
};

/* ---------- selecting and moving seats ---------- */

/** A rectangle in the world, such as the one dragged out on empty canvas to select seats. */
export interface WorldRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * What a selection rectangle touches: every seat it overlaps even partly, and whether it overlaps
 * the owner. A rectangle that only meets a seat's edge does not touch it.
 */
export const touchedBy = (
  drawing: Drawing,
  rect: WorldRect,
): { seats: Array<number>; owner: boolean } => {
  const touches = (box: Box): boolean =>
    box.x < rect.x + rect.w &&
    box.x + box.w > rect.x &&
    box.y < rect.y + rect.h &&
    box.y + box.h > rect.y;
  return {
    seats: drawing.seats
      .filter((seat) => touches({ x: seat.x, y: seat.y, w: SEAT_W, h: SEAT_H }))
      .map((seat) => seat.id),
    owner: touches(ownerBox(drawing.seats)),
  };
};

/**
 * Where each seat of `ids` lands when the group is dragged by (dx, dy) screen px at zoom `k`: every
 * seat moves by the same offset, snapped to 8px, so the group keeps its shape even where a seat sits
 * off the grid.
 */
export const movedGroup = (
  drawing: Drawing,
  ids: ReadonlyArray<number>,
  drag: { dx: number; dy: number; k: number },
): Map<number, { x: number; y: number }> => {
  const ox = snap8(drag.dx / drag.k);
  const oy = snap8(drag.dy / drag.k);
  const moving = new Set(ids);
  return new Map(
    drawing.seats
      .filter((seat) => moving.has(seat.id))
      .map((seat) => [seat.id, { x: seat.x + ox, y: seat.y + oy }]),
  );
};

/** The drawing with each seat in `moved` at its new spot. */
export const withSeatsAt = (
  drawing: Drawing,
  moved: ReadonlyMap<number, { x: number; y: number }>,
): Drawing => ({
  ...drawing,
  seats: drawing.seats.map((seat) => {
    const at = moved.get(seat.id);
    return at === undefined ? seat : { ...seat, x: at.x, y: at.y };
  }),
});

/**
 * Why a drop of one seat or a group must be put back, or null when every moved seat may stay where
 * it was dropped. The whole move is judged at once, so seats of one group never refuse each other.
 */
export const dropRefusal = (
  drawing: Drawing,
  moved: ReadonlyMap<number, { x: number; y: number }>,
): string | null => faultsAdded(sceneOf(drawing), sceneOf(withSeatsAt(drawing, moved)))[0] ?? null;

/**
 * Why changing a line's kind or ends must be refused, or null (the same test as a removal). A change
 * that makes a delegate line onto a seat with another delegator replaces that line, so it is left out.
 */
export const lineChangeRefusal = (
  drawing: Drawing,
  lineId: number,
  patch: { kind?: OrgLineKind; fromSeatId?: number; toSeatId?: number },
): string | null => {
  const old = drawing.lines.find((line) => line.id === lineId);
  const changed = old === undefined ? undefined : { ...old, ...patch };
  const after: Drawing = {
    ...drawing,
    lines: drawing.lines.flatMap((line) => {
      if (line.id === lineId) {
        return changed === undefined ? [] : [changed];
      }
      const replaced =
        changed?.kind === 'delegate' &&
        line.kind === 'delegate' &&
        line.toSeatId === changed.toSeatId;
      return replaced ? [] : [line];
    }),
  };
  const [fault] = faultsAdded(sceneOf(drawing), sceneOf(after));
  return fault === undefined ? null : `That change would leave a line with no path. ${fault}`;
};

/**
 * A free spot for a new seat near the middle of the view that `accepts` (the caller checks the
 * lines still route with a seat there), or null when none is near.
 */
export const freeSpot = (
  drawing: Drawing,
  view: { x: number; y: number; w: number; h: number },
  accepts: (x: number, y: number) => boolean = () => true,
): { x: number; y: number } | null => {
  const boxes = drawing.seats.map((seat) => ({ x: seat.x, y: seat.y, w: SEAT_W, h: SEAT_H }));
  const x0 = snap8(view.x + view.w / 2 - SEAT_W / 2);
  const y0 = snap8(view.y + view.h / 2 - SEAT_H / 2);
  for (let ring = 0; ring < 10; ring += 1) {
    for (let dx = -ring; dx <= ring; dx += 1) {
      for (let dy = -ring; dy <= ring; dy += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) === ring) {
          const x = x0 + dx * COLUMN;
          const y = y0 + dy * 80;
          if (!overlapsAny(boxes, x, y) && accepts(x, y)) {
            return { x, y };
          }
        }
      }
    }
  }
  return null;
};

/** The drawing the editor shows: the chart's seats named by their agents, where each sits. */
export const drawingOf = (
  chart: {
    seats: ReadonlyArray<{ id: number; agentId: number; x: number | null; y: number | null }>;
    lines: ReadonlyArray<DrawnLine>;
    ownerLines: ReadonlyArray<DrawnOwnerLine>;
  },
  nameOf: (agentId: number) => string,
  held: ReadonlyMap<number, { x: number; y: number }>,
): Drawing => {
  const at = placeSeats(chart.seats, chart.lines);
  return {
    seats: chart.seats.map((seat) => {
      const spot = held.get(seat.id) ?? at.get(seat.id) ?? { x: 0, y: 0 };
      return { id: seat.id, name: nameOf(seat.agentId), x: spot.x, y: spot.y };
    }),
    lines: chart.lines.map(({ id, fromSeatId, toSeatId, kind }) => ({
      id,
      fromSeatId,
      toSeatId,
      kind,
    })),
    ownerLines: chart.ownerLines.map(({ id, seatId }) => ({ id, seatId })),
  };
};
