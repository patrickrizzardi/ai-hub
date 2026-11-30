import type { Box, LineSpec, Point, RoutedLine } from '@/components/canvas/routing';

import { LEVEL_PITCH, NODE_H, NODE_W } from './geometry';
import { blockOf } from './gutterBlock';
import type { Chief, Link, ProjectTree, TreeNode } from './sessionTrees';

/*
 * Where each session of the Running view sits: one tree per project lead, side by side, each
 * session centred over the span of the ones it dispatched, a consultant to the right of whoever
 * asked. A session's delegates stand in rows of at most ROW_MAX, one row under the next, so a session
 * with ninety of them is a block that stays about square and reads at Fit, never a strip thousands
 * of pixels wide, each with a gutter to its left and its own line down it (gutterBlock.ts). Ported
 * from the approved mockup (docs/mockups/org-chart.html, "layout"), the rows being the one addition
 * to it. A session with no
 * project (a chief) is a row above the trees it started, centred over the span of the leads and
 * chiefs it dispatched, with a delegate line down to each; the trees of one chief sit side by
 * side so those lines never cross another chief's. A chief that started no lead stands after the
 * trees, in its own column with room for its kids. The no-project sessions below a chief that
 * started no lead stand in a column to the right of it, one under the next, each joined to its
 * parent by a line out of the side; a dispatch from one tree into another is a line out of the side
 * too. Pure: trees in, boxes and the lines to route between them out.
 */

export { NODE_H, NODE_W };
const GAP_SIBLINGS = 40;
/** A session's delegates stand in rows of at most this many, so a big tree stays about square. */
const ROW_MAX = 8;
const GAP_TREES = 150;
const GAP_CONSULT = 56;
// narrowest a tree is laid out, so its label always fits
const TREE_MIN_W = 460;
const ROOT_TOP = 128;
const LEFT = 40;
/** The label sits this far above the lead's row. */
const LABEL_RISE = 54;
/** Extra room under the last row of chiefs, so their lines pass the tree labels cleanly. */
const CHIEF_CLEARANCE = 36;
/** A chief's kids stand this far right of it, room for a lane per line between them. */
const GAP_KIDS = 96;
const KID_PITCH = NODE_H + 24;
/** What a chief's kids need beyond the tree under it, past the gap and margin trees already leave. */
const KIDS_PAD = GAP_KIDS + NODE_W - (GAP_TREES - 40);
/** The gap kept between the lowest box above a tree and the tree's label. */
const ABOVE_LABEL = 62;

export interface TreeLabel {
  readonly leadId: string;
  readonly projectId: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
}

export interface RunLayout {
  readonly boxes: Readonly<Record<string, Box>>;
  readonly labels: ReadonlyArray<TreeLabel>;
  readonly delegates: ReadonlyArray<LineSpec>;
  readonly consults: ReadonlyArray<LineSpec>;
  /** Delegate lines whose target is not below them, routed out of a box's side. */
  readonly across: ReadonlyArray<LineSpec>;
  /** The lines of wrapped blocks, routed in their gutters: routeScene is not given these. */
  readonly routed: ReadonlyArray<RoutedLine>;
}

/** A line routed inside a subtree, in the subtree's own frame (x from its left edge, y from its root's top). */
interface RelLine {
  readonly id: string;
  readonly from: string;
  readonly pts: ReadonlyArray<Point>;
}

interface Placed {
  /** Each session's x within the tree and its y below the subtree's root. */
  readonly rel: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
  readonly cx: number;
  readonly w: number;
  /** Everything the subtree takes below its root's top, the gap to what stands under it included. */
  readonly height: number;
  /** The lines of the subtree's wrapped blocks, already routed. */
  readonly lines: ReadonlyArray<RelLine>;
}

/** The sessions each session dispatched or asked, in the order the tree lists them. */
type Kids = ReadonlyMap<string, ReadonlyArray<TreeNode>>;

const kidsOf = (nodes: ReadonlyArray<TreeNode>): Kids => {
  const kids = new Map<string, Array<TreeNode>>();
  for (const node of nodes) {
    if (node.parentId !== null) {
      kids.set(node.parentId, [...(kids.get(node.parentId) ?? []), node]);
    }
  }
  return kids;
};

/** `items` cut into runs of at most `size`, in order. */
const inRuns = <T>(items: ReadonlyArray<T>, size: number): Array<Array<T>> => {
  const runs: Array<Array<T>> = [];
  for (let from = 0; from < items.length; from += size) {
    runs.push(items.slice(from, from + size));
  }
  return runs;
};

/** A delegate's subtree, and where it stands from the left of its session's delegates and the top of the session. */
interface Slot {
  readonly placed: Placed;
  readonly x: number;
  readonly y: number;
}

/** How a session's delegates stand under it: where each subtree starts, the session's centre, the width taken. */
interface Arranged {
  readonly slots: ReadonlyArray<Slot>;
  readonly cx: number;
  readonly span: number;
  /** The wrapped block's own lines, from the session's frame. */
  readonly lines: ReadonlyArray<RelLine>;
}

/** Up to ROW_MAX delegates side by side, one level under the session, their lines routed by routeScene. */
const arrangeRow = (row: ReadonlyArray<Placed>): Arranged => {
  const slots: Array<Slot> = [];
  let cursor = 0;
  for (const placed of row) {
    slots.push({ placed, x: cursor, y: LEVEL_PITCH });
    cursor += placed.w + GAP_SIBLINGS;
  }
  const [first] = slots;
  const last = slots.at(-1);
  return {
    slots,
    cx:
      first === undefined || last === undefined
        ? NODE_W / 2
        : (first.placed.cx + first.x + last.placed.cx + last.x) / 2,
    span: Math.max(0, cursor - GAP_SIBLINGS),
    lines: [],
  };
};

/** More than ROW_MAX delegates: rows of them in aligned columns with gutters, their lines routed in the gutters. */
const arrangeBlock = (
  parentId: string,
  rows: ReadonlyArray<ReadonlyArray<{ readonly id: string; readonly placed: Placed }>>,
): Arranged => {
  const block = blockOf(
    rows.map((row) =>
      row.map(({ id, placed }) => ({
        id,
        slotWidth: placed.w,
        centre: placed.cx,
        slotHeight: placed.height,
      })),
    ),
  );
  const placedById = new Map(rows.flat().map(({ id, placed }) => [id, placed]));
  return {
    slots: block.slots.flatMap(({ id, x, y }) => {
      const placed = placedById.get(id);
      return placed === undefined ? [] : [{ placed, x, y }];
    }),
    cx: block.parentCentre,
    span: block.width,
    lines: block.lines.map(({ id, pts }) => ({ id, from: parentId, pts })),
  };
};

const shiftPoints = (pts: ReadonlyArray<Point>, dx: number, dy: number): Array<Point> =>
  pts.map(([x, y]): Point => [x + dx, y + dy]);

const shiftLine = (line: RelLine, dx: number, dy: number): RelLine => ({
  ...line,
  pts: shiftPoints(line.pts, dx, dy),
});

/** A subtree's wrapped-block lines at the world position of its origin. */
const inWorld = (lines: ReadonlyArray<RelLine>, left: number, top: number): Array<RoutedLine> =>
  lines.map(({ id, from, pts }) => ({
    id,
    kind: 'delegate',
    from,
    to: id,
    pts: shiftPoints(pts, left, top),
  }));

/**
 * One session and everything below it. Its delegates stand in one row, or, past ROW_MAX, in rows
 * of at most ROW_MAX in aligned columns with a gutter beside each (gutterBlock.ts); the session is
 * centred over the first row, which is the full one. O(n) time and memory in the sessions below
 * it for a row, and the block's band lanes are O(d^2) in its d delegates.
 */
const subtree = (id: string, kids: Kids): Placed => {
  const below = kids.get(id) ?? [];
  const delegates = below
    .filter((node) => node.via === 'delegate')
    .map((node) => ({ id: node.session.id, placed: subtree(node.session.id, kids) }));
  const consults = below.filter((node) => node.via === 'consult');
  const rows = inRuns(delegates, ROW_MAX);
  const { slots, cx, span, lines } =
    rows.length > 1
      ? arrangeBlock(id, rows)
      : arrangeRow((rows[0] ?? []).map(({ placed }) => placed));
  const left = cx - NODE_W / 2;
  const right = cx + NODE_W / 2 + consults.length * (GAP_CONSULT + NODE_W);
  // a subtree whose first child hangs left of the parent's own column shifts everything right
  const pad = -Math.min(0, left);
  const rel = new Map<string, { x: number; y: number }>();
  const routed: Array<RelLine> = lines.map((line) => shiftLine(line, pad, 0));
  for (const { placed, x, y } of slots) {
    for (const [key, at] of placed.rel) {
      rel.set(key, { x: at.x + x + pad, y: at.y + y });
    }
    routed.push(...placed.lines.map((line) => shiftLine(line, x + pad, y)));
  }
  rel.set(id, { x: left + pad, y: 0 });
  consults.forEach((node, index) => {
    rel.set(node.session.id, { x: left + pad + (index + 1) * (NODE_W + GAP_CONSULT), y: 0 });
  });
  const deepest = Math.max(...[...rel.values()].map((at) => at.y));
  return {
    rel,
    cx: cx + pad,
    w: Math.max(span, right) + pad,
    height: deepest + LEVEL_PITCH,
    lines: routed,
  };
};

/**
 * The trees in the order they are drawn: those under one chief side by side (a chief's own leads,
 * then the trees of the chiefs it dispatched), the chiefs' groups first, the rest after. Also the
 * extra room to leave after a tree, keyed by its lead, for the kids of the chief it ends.
 */
const drawOrder = (
  trees: ReadonlyArray<ProjectTree>,
  chiefs: ReadonlyArray<Chief>,
): { readonly order: Array<ProjectTree>; readonly pad: ReadonlyMap<string, number> } => {
  const ordered: Array<ProjectTree> = [];
  const pad = new Map<string, number>();
  const visit = (chief: Chief): void => {
    for (const leadId of chief.leadIds) {
      const tree = trees.find((candidate) => candidate.leadId === leadId);
      if (tree !== undefined) {
        ordered.push(tree);
      }
    }
    for (const below of chiefs.filter((candidate) => candidate.parentId === chief.session.id)) {
      visit(below);
    }
    const last = ordered.at(-1);
    if (chief.kids.length > 0 && last !== undefined) {
      pad.set(last.leadId, Math.max(pad.get(last.leadId) ?? 0, KIDS_PAD));
    }
  };
  for (const top of chiefs.filter((chief) => chief.parentId === null)) {
    visit(top);
  }
  return {
    order: [...ordered, ...trees.filter((tree) => !ordered.includes(tree))],
    pad,
  };
};

/** The row a chief stands on, counting from 1: one, plus one for each level of chiefs it is nested in. */
const depthOf = (chief: Chief, chiefs: ReadonlyArray<Chief>): number => {
  const parent = chiefs.find((candidate) => candidate.session.id === chief.parentId);
  return parent === undefined ? 1 : 1 + depthOf(parent, chiefs);
};

/** How many rows of chiefs stand above the trees. */
const chiefRows = (chiefs: ReadonlyArray<Chief>): number =>
  Math.max(0, ...chiefs.map((chief) => depthOf(chief, chiefs)));

/** Where the trees start: under the chiefs' rows, and under the lowest of a chief's kids. */
const treesTopOf = (chiefs: ReadonlyArray<Chief>): number => {
  const rows = chiefRows(chiefs);
  const rowsBottom = rows === 0 ? ROOT_TOP : ROOT_TOP + rows * LEVEL_PITCH + CHIEF_CLEARANCE;
  const kidsBottoms = chiefs.flatMap((chief) =>
    chief.kids.length === 0
      ? []
      : [
          ROOT_TOP +
            (depthOf(chief, chiefs) - 1) * LEVEL_PITCH +
            (chief.kids.length - 1) * KID_PITCH +
            NODE_H +
            ABOVE_LABEL +
            LABEL_RISE,
        ],
  );
  return Math.max(rowsBottom, ...kidsBottoms);
};

/**
 * The scene of every tree and the chiefs above them: boxes in world units, a label over each tree,
 * and the lines to route.
 */
export const layoutTrees = (
  trees: ReadonlyArray<ProjectTree>,
  chiefs: ReadonlyArray<Chief> = [],
  links: ReadonlyArray<Link> = [],
): RunLayout => {
  const boxes: Record<string, Box> = {};
  const labels: Array<TreeLabel> = [];
  const delegates: Array<LineSpec> = [];
  const consults: Array<LineSpec> = [];
  const across: Array<LineSpec> = [];
  const routed: Array<RoutedLine> = [];
  const treesTop = treesTopOf(chiefs);
  const leadCentres = new Map<string, number>();
  const { order, pad } = drawOrder(trees, chiefs);
  let x0 = LEFT;
  for (const tree of order) {
    const placed = subtree(tree.leadId, kidsOf(tree.nodes));
    const width = Math.max(placed.w, TREE_MIN_W);
    const offset = (width - placed.w) / 2;
    let x1 = Infinity;
    let x2 = -Infinity;
    for (const [id, at] of placed.rel) {
      const x = x0 + offset + at.x;
      boxes[id] = { x, y: treesTop + at.y, w: NODE_W, h: NODE_H };
      x1 = Math.min(x1, x);
      x2 = Math.max(x2, x + NODE_W);
    }
    leadCentres.set(tree.leadId, (boxes[tree.leadId]?.x ?? x0) + NODE_W / 2);
    // the label spans the tree, never narrower than the room its text needs
    const labelW = Math.max(x2 - x1, TREE_MIN_W);
    labels.push({
      leadId: tree.leadId,
      projectId: tree.projectId,
      x: (x1 + x2) / 2 - labelW / 2,
      y: treesTop - LABEL_RISE,
      w: labelW,
    });
    routed.push(...inWorld(placed.lines, x0 + offset, treesTop));
    const routedIds = new Set(placed.lines.map((line) => line.id));
    for (const node of tree.nodes) {
      if (node.parentId !== null && !routedIds.has(node.session.id)) {
        const spec = { id: node.session.id, from: node.parentId, to: node.session.id };
        (node.via === 'consult' ? consults : delegates).push(spec);
      }
    }
    x0 += width + GAP_TREES + (pad.get(tree.leadId) ?? 0);
  }
  // where the next chief with nothing under it to centre over stands: after the trees
  let free = x0;
  // a chief is centred over the leads and chiefs it dispatched, so it is placed after them
  const placeChief = (chief: Chief, depth: number): number => {
    const below = chiefs.filter((candidate) => candidate.parentId === chief.session.id);
    const centres = [
      ...chief.leadIds.flatMap((id) => leadCentres.get(id) ?? []),
      ...below.map((candidate) => placeChief(candidate, depth + 1)),
    ];
    let cx = (Math.min(...centres) + Math.max(...centres)) / 2;
    if (centres.length === 0) {
      cx = free + NODE_W / 2;
      free += NODE_W + (chief.kids.length > 0 ? GAP_KIDS + NODE_W : 0) + GAP_TREES;
    }
    boxes[chief.session.id] = {
      x: cx - NODE_W / 2,
      y: ROOT_TOP + depth * LEVEL_PITCH,
      w: NODE_W,
      h: NODE_H,
    };
    for (const id of [...chief.leadIds, ...below.map((candidate) => candidate.session.id)]) {
      delegates.push({ id, from: chief.session.id, to: id });
    }
    chief.kids.forEach((kid, index) => {
      const { id } = kid.session;
      boxes[id] = {
        x: cx - NODE_W / 2 + NODE_W + GAP_KIDS,
        y: ROOT_TOP + depth * LEVEL_PITCH + index * KID_PITCH,
        w: NODE_W,
        h: NODE_H,
      };
      const spec = { id, from: kid.parentId ?? chief.session.id, to: id };
      (kid.via === 'consult' ? consults : across).push(spec);
    });
    return cx;
  };
  for (const top of chiefs.filter((chief) => chief.parentId === null)) {
    placeChief(top, 0);
  }
  // a dispatch into another tree: both ends are drawn, or it is not a line
  for (const link of links) {
    if (boxes[link.from] !== undefined && boxes[link.to] !== undefined) {
      (link.via === 'consult' ? consults : across).push({
        id: link.to,
        from: link.from,
        to: link.to,
      });
    }
  }
  return { boxes, labels, delegates, consults, across, routed };
};
