import type { NodeKey, PlanNode, PlanTree, TreeNode } from './tree';

export interface Outline {
  readonly chapters: ReadonlyArray<NodeKey>;
  readonly unlinked: ReadonlyArray<NodeKey>;
}

const isPlan = (node: TreeNode | undefined): node is PlanNode => node?.kind === 'plan';

export const outlineOf = (tree: PlanTree): Outline => {
  const roots = tree.roots.flatMap((root) => {
    const node = tree.nodes.get(root);
    return isPlan(node) ? [node] : [];
  });
  return {
    chapters: roots.filter((root) => root.plan.level === 'strategic').map((root) => root.key),
    unlinked: roots.filter((root) => root.plan.level !== 'strategic').map((root) => root.key),
  };
};

export const childPlansOf = (tree: PlanTree, node: TreeNode): Array<PlanNode> =>
  node.children.flatMap((child) => {
    const found = tree.nodes.get(child);
    return isPlan(found) ? [found] : [];
  });

export const openableChildren = (
  tree: PlanTree,
  node: TreeNode,
  withCards: boolean,
): Array<NodeKey> =>
  node.children.filter((child) => withCards || tree.nodes.get(child)?.kind === 'plan');

export const numbersOf = (tree: PlanTree): Map<NodeKey, string> => {
  const numbers = new Map<NodeKey, string>();
  const number = (node: PlanNode, prefix: string): void => {
    numbers.set(node.key, prefix);
    childPlansOf(tree, node).forEach((child, at) => number(child, `${prefix}.${at + 1}`));
  };
  outlineOf(tree).chapters.forEach((key, at) => {
    const node = tree.nodes.get(key);
    if (isPlan(node)) {
      number(node, String(at + 1));
    }
  });
  return numbers;
};

export const firstSelection = (tree: PlanTree): NodeKey | null => {
  const { chapters, unlinked } = outlineOf(tree);
  return chapters[0] ?? unlinked[0] ?? null;
};
