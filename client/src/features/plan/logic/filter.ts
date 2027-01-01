import type { PlanRollup, TaskStatus, TaskView } from '@shared/validation/Board';

import type { NodeKey, PlanTree } from './tree';
import { chainOf } from './tree';

export type RollupState = PlanRollup['state'];
export type PlanFilter = 'all' | RollupState;

export const filterOrder: ReadonlyArray<PlanFilter> = ['all', 'doing', 'notStarted', 'done'];

export const rollupWords: Readonly<Record<RollupState, string>> = {
  notStarted: 'Not started',
  doing: 'Doing',
  done: 'Done',
};

export const filterCounts = (tree: PlanTree): Record<PlanFilter, number> => {
  const counts: Record<PlanFilter, number> = { all: 0, doing: 0, notStarted: 0, done: 0 };
  for (const node of tree.nodes.values()) {
    if (node.kind === 'plan') {
      counts.all += 1;
      counts[node.plan.rollup.state] += 1;
    }
  }
  return counts;
};

export interface FilterView {
  readonly matches: ReadonlySet<NodeKey>;
  readonly context: ReadonlySet<NodeKey>;
}

export const viewOf = (tree: PlanTree, filter: PlanFilter): FilterView | null => {
  if (filter === 'all') {
    return null;
  }
  const matches = new Set<NodeKey>();
  const context = new Set<NodeKey>();
  for (const node of tree.nodes.values()) {
    if (node.kind === 'plan' && node.plan.rollup.state === filter) {
      matches.add(node.key);
    }
  }
  for (const key of matches) {
    for (const above of chainOf(tree, key).slice(1)) {
      if (!matches.has(above.key)) {
        context.add(above.key);
      }
    }
  }
  return { matches, context };
};

const startedStatuses: ReadonlySet<TaskStatus> = new Set(['inProgress', 'needsReview', 'inReview']);

export const cardState = (card: TaskView): RollupState => {
  if (card.status === 'done') {
    return 'done';
  }
  return startedStatuses.has(card.status) ? 'doing' : 'notStarted';
};
