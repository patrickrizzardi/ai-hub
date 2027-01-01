import type {
  BoardPlanView,
  BoardView,
  TaskStatus,
  TaskTodoView,
  TaskView,
} from '@shared/validation/Board';

import { isWaiting } from '@/lib/cards';

import { isListedPlan } from '../../board/logic/model';

/*
 * The Plan tab's tree, built from one project's board (GET /board?project=<id>): each plan whose
 * parent is not on the board is a root; under a plan sit its child plans, then its own cards in
 * dependency order (a rapid plan's cards are its phases); under a card sit its steps (todos) in
 * their order. No React and no network here.
 */

export type NodeKey = `plan-${number}` | `card-${number}` | `step-${number}`;

interface NodeBase {
  readonly key: NodeKey;
  readonly parent: NodeKey | null;
  readonly children: ReadonlyArray<NodeKey>;
}

export interface PlanNode extends NodeBase {
  readonly kind: 'plan';
  readonly plan: BoardPlanView;
}

export interface CardNode extends NodeBase {
  readonly kind: 'card';
  readonly card: TaskView;
  /** Its place among its plan's cards, from 1, in dependency order. */
  readonly index: number;
  readonly of: number;
}

export type StepState = 'done' | 'now' | 'todo';

export interface StepNode extends NodeBase {
  readonly kind: 'step';
  readonly step: TaskTodoView;
  readonly index: number;
  readonly of: number;
  readonly state: StepState;
}

export type TreeNode = PlanNode | CardNode | StepNode;

export interface PlanTree {
  readonly roots: ReadonlyArray<NodeKey>;
  readonly nodes: ReadonlyMap<NodeKey, TreeNode>;
}

export const planKey = (id: number): NodeKey => `plan-${id}`;
export const cardKey = (id: number): NodeKey => `card-${id}`;
const stepKey = (id: number): NodeKey => `step-${id}`;

/** The key an address names (`?item=card-41`); null for anything else. */
export const keyOf = (word: string | null): NodeKey | null =>
  word !== null && /^(?:plan|card|step)-[1-9]\d*$/.test(word) ? (word as NodeKey) : null;

/**
 * The cards in dependency order: a card comes after every card of the same list it depends on,
 * and otherwise in id order. A dependency loop (which the hub refuses) falls back to id order.
 */
export const dependencyOrder = (cards: ReadonlyArray<TaskView>): Array<TaskView> => {
  const pending = [...cards].sort((a, b) => a.id - b.id);
  const ids = new Set(pending.map((card) => card.id));
  const placed = new Set<number>();
  const out: Array<TaskView> = [];
  while (pending.length > 0) {
    const next = pending.findIndex((card) =>
      card.dependsOn.every((id) => !ids.has(id) || placed.has(id)),
    );
    const [card] = pending.splice(next === -1 ? 0 : next, 1);
    if (card === undefined) {
      break;
    }
    placed.add(card.id);
    out.push(card);
  }
  return out;
};

const stepStates = (card: TaskView, steps: ReadonlyArray<TaskTodoView>): Array<StepState> => {
  const now = card.status === 'inProgress' ? steps.findIndex((step) => !step.done) : -1;
  return steps.map((step, index) => {
    if (step.done) {
      return 'done';
    }
    return index === now ? 'now' : 'todo';
  });
};

export const buildTree = (board: BoardView): PlanTree => {
  const nodes = new Map<NodeKey, TreeNode>();
  const plans = [...board.plans].sort((a, b) => a.id - b.id);
  const planIds = new Set(plans.map((plan) => plan.id));
  const parentOf = (plan: BoardPlanView): number | null =>
    plan.parentPlanId !== null && planIds.has(plan.parentPlanId) ? plan.parentPlanId : null;
  for (const plan of plans) {
    const cards = dependencyOrder(board.tasks.filter((task) => task.planId === plan.id));
    const parent = parentOf(plan);
    nodes.set(planKey(plan.id), {
      kind: 'plan',
      key: planKey(plan.id),
      parent: parent === null ? null : planKey(parent),
      plan,
      children: [
        ...plans.filter((child) => parentOf(child) === plan.id).map((child) => planKey(child.id)),
        ...cards.map((card) => cardKey(card.id)),
      ],
    });
    cards.forEach((card, cardIndex) => {
      const steps = board.todos
        .filter((todo) => todo.taskId === card.id)
        .sort((a, b) => a.position - b.position || a.id - b.id);
      const states = stepStates(card, steps);
      nodes.set(cardKey(card.id), {
        kind: 'card',
        key: cardKey(card.id),
        parent: planKey(plan.id),
        card,
        index: cardIndex + 1,
        of: cards.length,
        children: steps.map((step) => stepKey(step.id)),
      });
      steps.forEach((step, stepIndex) => {
        nodes.set(stepKey(step.id), {
          kind: 'step',
          key: stepKey(step.id),
          parent: cardKey(card.id),
          step,
          index: stepIndex + 1,
          of: steps.length,
          state: states[stepIndex] ?? 'todo',
          children: [],
        });
      });
    });
  }
  return {
    roots: plans.filter((plan) => parentOf(plan) === null).map((plan) => planKey(plan.id)),
    nodes,
  };
};

/**
 * The tree the Plan tab shows: without the cancelled plans (and so their cards) unless
 * `withCancelled`, a plan whose parent is left out becoming a top plan; and how many plans are
 * cancelled.
 */
export const shownTree = (
  board: BoardView,
  withCancelled: boolean,
): { tree: PlanTree; cancelled: number } => {
  const kept = board.plans.filter((plan) => isListedPlan(plan));
  return {
    tree: buildTree(withCancelled ? board : { ...board, plans: kept }),
    cancelled: board.plans.length - kept.length,
  };
};

/** The node and every node above it, the node first; empty for a key the tree does not hold. */
export const chainOf = (tree: PlanTree, key: NodeKey | null): Array<TreeNode> => {
  const out: Array<TreeNode> = [];
  for (let at = key === null ? undefined : tree.nodes.get(key); at !== undefined;) {
    out.push(at);
    at = at.parent === null ? undefined : tree.nodes.get(at.parent);
  }
  return out;
};

/** Every card at or under a node. */
export const cardsUnder = (tree: PlanTree, key: NodeKey): Array<TaskView> => {
  const node = tree.nodes.get(key);
  if (node === undefined || node.kind === 'step') {
    return [];
  }
  if (node.kind === 'card') {
    return [node.card];
  }
  return node.children.flatMap((child) => cardsUnder(tree, child));
};

/** The statuses a card is live in: someone is working it, checking it, or it waits on a call. */
const liveStatuses: ReadonlySet<TaskStatus> = new Set([
  'inProgress',
  'needsReview',
  'inReview',
  'blocked',
]);

export const isLive = (card: TaskView): boolean => liveStatuses.has(card.status);

/** A card whose verifiers are still out: in needsReview with a session of its round unanswered. */
export const isVerifying = (card: TaskView): boolean =>
  card.status === 'needsReview' && card.verifications.some((check) => check.verdict === null);

/** The tree's cards waiting on the owner, in tree order. */
export const waitingCards = (tree: PlanTree): Array<TaskView> =>
  tree.roots.flatMap((root) => cardsUnder(tree, root)).filter(isWaiting);

export interface Progress {
  /** The cards that count: everything but the cancelled. */
  readonly total: number;
  readonly done: number;
  /** In progress, needs review or in review. */
  readonly live: number;
  readonly blocked: number;
  readonly verifying: number;
  readonly waiting: number;
  readonly failed: number;
}

export const progressOf = (cards: ReadonlyArray<TaskView>): Progress => {
  const counted = cards.filter((card) => card.status !== 'cancelled');
  const count = (test: (card: TaskView) => boolean): number => counted.filter(test).length;
  return {
    total: counted.length,
    done: count((card) => card.status === 'done'),
    live: count((card) => isLive(card) && card.status !== 'blocked'),
    blocked: count((card) => card.status === 'blocked'),
    verifying: count(isVerifying),
    waiting: count(isWaiting),
    failed: count((card) => card.failedVerifications > 0 && card.status !== 'done'),
  };
};

export const planLabel = (plan: BoardPlanView): string => `plan #${plan.id}`;

/** How many of the tree's cards are live: the Plan tab's count. */
export const liveCount = (tree: PlanTree): number =>
  tree.roots.flatMap((root) => cardsUnder(tree, root)).filter(isLive).length;
