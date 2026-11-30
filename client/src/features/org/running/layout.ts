import type { Box, LineSpec } from '@/components/canvas/routing';

import type { Chief, Link, ProjectTree, TreeNode } from './sessionTrees';

/*
 * Where each session of the Running view sits: one tree per project lead, side by side, each
 * session centred over the span of the ones it dispatched, a consultant to the right of whoever
 * asked. A session's delegates stand in rows of at most ROW_MAX, one row under the next, so a session
 * with ninety of them is a block that stays about square and reads at Fit, never a strip thousands
 * of pixels wide. Ported from the approved mockup (docs/mockups/org-chart.html, "layout"), the
 * rows being the one addition to it. A session with no
 * project (a chief) is a row above the trees it started, centred over the span of the leads and
 * chiefs it dispatched, with a delegate line down to each; the trees of one chief sit side by
 * side so those lines never cross another chief's. A chief that started no lead stands after the
 * trees, in its own column with room for its kids. The no-project sessions below a chief that
 * started no lead stand in a column to the right of it, one under the next, each joined to its
 * parent by a line out of the side; a dispatch from one tree into another is a line out of the side
 * too. Pure: trees in, boxes and the lines to route between them out.
 */

export const NODE_W = 208;
export const NODE_H = 88;
const GAP_SIBLINGS = 40;
/** A session's delegates stand in rows of at most this many, so a big tree stays about square. */
const ROW_MAX = 8;
const LEVEL_PITCH = 168;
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
}

interface Placed {
  /** Each session's x within the tree and its depth below the subtree's root. */
  readonly rel: ReadonlyMap<string, { readonly x: number; readonly d: number }>;
  readonly cx: number;
  readonly w: number;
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

/** One row of a session's delegates, side by side: each subtree and how far right it starts. */
interface Row {
  readonly parts: ReadonlyArray<{ readonly placed: Placed; readonly shift: number }>;
  readonly span: number;
  /** How many levels the row takes: its deepest subtree, counting the delegate's own row. */
  readonly levels: number;
}

const rowOf = (nodes: ReadonlyArray<TreeNode>, kids: Kids): Row => {
  const parts: Array<{ placed: Placed; shift: number }> = [];
  let cursor = 0;
  for (const child of nodes) {
    const placed = subtree(child.session.id, kids);
    parts.push({ placed, shift: cursor });
    cursor += placed.w + GAP_SIBLINGS;
  }
  const deepest = Math.max(
    ...parts.flatMap(({ placed }) => [...placed.rel.values()].map((at) => at.d)),
  );
  return { parts, span: cursor - GAP_SIBLINGS, levels: deepest + 1 };
};

/**
 * One session and everything below it. Its delegates stand in rows of at most ROW_MAX, each row
 * starting at the left and under the levels the row above takes, and the session is centred over the
 * first row, which is the full one. O(n) time and memory in the sessions below it.
 */
const subtree = (id: string, kids: Kids): Placed => {
  const below = kids.get(id) ?? [];
  const delegates = below.filter((node) => node.via === 'delegate');
  const consults = below.filter((node) => node.via === 'consult');
  const rows = inRuns(delegates, ROW_MAX).map((run) => rowOf(run, kids));
  const [firstRow] = rows;
  const firstPart = firstRow?.parts[0];
  const lastPart = firstRow?.parts.at(-1);
  const span = Math.max(0, ...rows.map((row) => row.span));
  const cx =
    firstPart === undefined || lastPart === undefined
      ? NODE_W / 2
      : (firstPart.placed.cx + firstPart.shift + lastPart.placed.cx + lastPart.shift) / 2;
  const left = cx - NODE_W / 2;
  const right = cx + NODE_W / 2 + consults.length * (GAP_CONSULT + NODE_W);
  // a subtree whose first child hangs left of the parent's own column shifts everything right
  const pad = -Math.min(0, left);
  const rel = new Map<string, { x: number; d: number }>();
  let top = 1;
  for (const row of rows) {
    for (const { placed, shift } of row.parts) {
      for (const [key, at] of placed.rel) {
        rel.set(key, { x: at.x + shift + pad, d: at.d + top });
      }
    }
    top += row.levels;
  }
  rel.set(id, { x: left + pad, d: 0 });
  consults.forEach((node, index) => {
    rel.set(node.session.id, { x: left + pad + (index + 1) * (NODE_W + GAP_CONSULT), d: 0 });
  });
  return { rel, cx: cx + pad, w: Math.max(span, right) + pad };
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
      boxes[id] = { x, y: treesTop + at.d * LEVEL_PITCH, w: NODE_W, h: NODE_H };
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
    for (const node of tree.nodes) {
      if (node.parentId !== null) {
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
  return { boxes, labels, delegates, consults, across };
};
