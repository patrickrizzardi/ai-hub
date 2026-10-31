import type { Box, LineSpec } from '@/components/canvas/routing';

import type { Chief, ProjectTree, TreeNode } from './sessionTrees';

/*
 * Where each session of the Running view sits: one tree per project lead, side by side, each
 * session centred over the span of the ones it dispatched, a consultant to the right of whoever
 * asked. Ported from the approved mockup (docs/mockups/org-chart.html, "layout"). A session with no
 * project (a chief) is a row above the trees it started, centred over the span of the leads and
 * chiefs it dispatched, with a delegate line down to each; the trees of one chief sit side by
 * side so those lines never cross another chief's. Pure: trees in, boxes and the lines to route
 * between them out.
 */

export const NODE_W = 208;
export const NODE_H = 88;
const GAP_SIBLINGS = 40;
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

const subtree = (id: string, kids: Kids): Placed => {
  const below = kids.get(id) ?? [];
  const delegates = below.filter((node) => node.via === 'delegate');
  const consults = below.filter((node) => node.via === 'consult');
  const parts: Array<{ placed: Placed; shift: number }> = [];
  let cursor = 0;
  for (const child of delegates) {
    const placed = subtree(child.session.id, kids);
    parts.push({ placed, shift: cursor });
    cursor += placed.w + GAP_SIBLINGS;
  }
  const [first] = parts;
  const last = parts.at(-1);
  const span = parts.length > 0 ? cursor - GAP_SIBLINGS : 0;
  const cx =
    first === undefined || last === undefined
      ? NODE_W / 2
      : (first.placed.cx + first.shift + last.placed.cx + last.shift) / 2;
  const left = cx - NODE_W / 2;
  const right = cx + NODE_W / 2 + consults.length * (GAP_CONSULT + NODE_W);
  // a subtree whose first child hangs left of the parent's own column shifts everything right
  const pad = -Math.min(0, left);
  const rel = new Map<string, { x: number; d: number }>();
  for (const { placed, shift } of parts) {
    for (const [key, at] of placed.rel) {
      rel.set(key, { x: at.x + shift + pad, d: at.d + 1 });
    }
  }
  rel.set(id, { x: left + pad, d: 0 });
  consults.forEach((node, index) => {
    rel.set(node.session.id, { x: left + pad + (index + 1) * (NODE_W + GAP_CONSULT), d: 0 });
  });
  return { rel, cx: cx + pad, w: Math.max(span, right) + pad };
};

/**
 * The trees in the order they are drawn: those under one chief side by side (a chief's own leads,
 * then the trees of the chiefs it dispatched), the chiefs' groups first, the rest after.
 */
const drawOrder = (
  trees: ReadonlyArray<ProjectTree>,
  chiefs: ReadonlyArray<Chief>,
): Array<ProjectTree> => {
  const ordered: Array<ProjectTree> = [];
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
  };
  for (const top of chiefs.filter((chief) => chief.parentId === null)) {
    visit(top);
  }
  return [...ordered, ...trees.filter((tree) => !ordered.includes(tree))];
};

/** How many rows of chiefs stand above the trees: one, plus one for each level of chiefs nested in another. */
const chiefRows = (chiefs: ReadonlyArray<Chief>): number => {
  const depthOf = (chief: Chief): number => {
    const parent = chiefs.find((candidate) => candidate.session.id === chief.parentId);
    return parent === undefined ? 1 : 1 + depthOf(parent);
  };
  return Math.max(0, ...chiefs.map(depthOf));
};

/**
 * The scene of every tree and the chiefs above them: boxes in world units, a label over each tree,
 * and the lines to route.
 */
export const layoutTrees = (
  trees: ReadonlyArray<ProjectTree>,
  chiefs: ReadonlyArray<Chief> = [],
): RunLayout => {
  const boxes: Record<string, Box> = {};
  const labels: Array<TreeLabel> = [];
  const delegates: Array<LineSpec> = [];
  const consults: Array<LineSpec> = [];
  const rows = chiefRows(chiefs);
  const treesTop = ROOT_TOP + (rows === 0 ? 0 : rows * LEVEL_PITCH + CHIEF_CLEARANCE);
  const leadCentres = new Map<string, number>();
  let x0 = LEFT;
  for (const tree of drawOrder(trees, chiefs)) {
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
    x0 += width + GAP_TREES;
  }
  // a chief is centred over the leads and chiefs it dispatched, so it is placed after them
  const placeChief = (chief: Chief, depth: number): number => {
    const below = chiefs.filter((candidate) => candidate.parentId === chief.session.id);
    const centres = [
      ...chief.leadIds.flatMap((id) => leadCentres.get(id) ?? []),
      ...below.map((candidate) => placeChief(candidate, depth + 1)),
    ];
    const cx = (Math.min(...centres) + Math.max(...centres)) / 2;
    boxes[chief.session.id] = {
      x: cx - NODE_W / 2,
      y: ROOT_TOP + depth * LEVEL_PITCH,
      w: NODE_W,
      h: NODE_H,
    };
    for (const id of [...chief.leadIds, ...below.map((candidate) => candidate.session.id)]) {
      delegates.push({ id, from: chief.session.id, to: id });
    }
    return cx;
  };
  for (const top of chiefs.filter((chief) => chief.parentId === null)) {
    placeChief(top, 0);
  }
  return { boxes, labels, delegates, consults };
};
