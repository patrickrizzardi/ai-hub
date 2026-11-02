import type {
  BoardPlanView,
  DependencyGate,
  TaskStatus,
  TaskTodoView,
  TaskView,
  TriggerKind,
} from '@shared/validation/Board';
import { meetsGate } from '@shared/validation/Board';

import { isWaiting } from '@/lib/cards';

import { dateTimeLabel } from './time';

/* The board's vocabulary and every derived fact about a set of cards, as pure functions. */

export const statusLabels: Readonly<Record<TaskStatus, string>> = {
  backlog: 'Backlog',
  queued: 'Queued',
  inProgress: 'In progress',
  needsReview: 'Needs review',
  inReview: 'In review',
  blocked: 'Blocked',
  parked: 'Parked',
  done: 'Done',
  cancelled: 'Cancelled',
};

export type GroupKey = 'backlog' | 'queued' | 'doing' | 'review' | 'held' | 'closed';

export interface Group {
  readonly key: GroupKey;
  readonly label: string;
  readonly statuses: ReadonlyArray<TaskStatus>;
  /** The line under the column's name. */
  readonly hint: string;
}

/** The nine statuses folded into the six columns. */
const backlogGroup: Group = {
  key: 'backlog',
  label: 'Backlog',
  statuses: ['backlog'],
  hint: 'Patrick and permitted agents move cards out',
};

export const groups: ReadonlyArray<Group> = [
  backlogGroup,
  {
    key: 'queued',
    label: 'Queued',
    statuses: ['queued'],
    hint: 'Next up · the agent accepts to start',
  },
  { key: 'doing', label: 'Doing', statuses: ['inProgress'], hint: 'In progress' },
  {
    key: 'review',
    label: 'Review',
    statuses: ['needsReview', 'inReview'],
    hint: 'Needs review · In review',
  },
  { key: 'held', label: 'Held', statuses: ['blocked', 'parked'], hint: 'Blocked · Parked' },
  { key: 'closed', label: 'Closed', statuses: ['done', 'cancelled'], hint: 'click' },
];

export const groupOf = (status: TaskStatus): Group =>
  groups.find((group) => group.statuses.includes(status)) ?? backlogGroup;

/** The status menu lists the statuses grouped as the columns are. */
export const orderedStatuses: ReadonlyArray<TaskStatus> = groups.flatMap((group) => group.statuses);

/** The one-click next step from each status, and what its button says. */
export const nextStep: Readonly<Record<TaskStatus, { to: TaskStatus; label: string }>> = {
  backlog: { to: 'queued', label: 'Queue it' },
  queued: { to: 'inProgress', label: 'Start' },
  inProgress: { to: 'needsReview', label: 'Send for review' },
  needsReview: { to: 'inReview', label: 'Start review' },
  inReview: { to: 'done', label: 'Mark done' },
  blocked: { to: 'inProgress', label: 'Unblock' },
  parked: { to: 'backlog', label: 'Back to backlog' },
  done: { to: 'backlog', label: 'Reopen' },
  cancelled: { to: 'backlog', label: 'Reopen' },
};

/** A card's number as the board writes it. */
export const cardNumber = (id: number): string => `#${id}`;

/** What brings a parked card back, as a sentence. */
export const triggerText = (task: TaskView): string => {
  if (task.triggerKind === 'cardDone') {
    return task.triggerTaskId === null
      ? ''
      : `Fires when ${cardNumber(task.triggerTaskId)} reaches Done`;
  }
  if (task.triggerKind === 'date') {
    return task.triggerAt === null ? '' : `On ${dateTimeLabel(task.triggerAt)}`;
  }
  if (task.triggerKind === 'fileChange') {
    return task.triggerPath === null ? '' : `When ${task.triggerPath} changes`;
  }
  return task.triggerText ?? '';
};

const triggerKindWords: Readonly<Record<TriggerKind, string>> = {
  text: 'a sentence',
  cardDone: 'when a card is done',
  date: 'a date',
  fileChange: 'a file change',
};

/** The trigger's kind, for the small heading over its sentence. */
export const triggerKindWord = (kind: TriggerKind): string => triggerKindWords[kind];

/** The board edits the two trigger kinds it has a form for; a date or a file change is set elsewhere. */
export const triggerEditable = (kind: TriggerKind): boolean =>
  kind === 'text' || kind === 'cardDone';

export type CardIndex = ReadonlyMap<number, TaskView>;

export const indexOf = (tasks: ReadonlyArray<TaskView>): CardIndex =>
  new Map(tasks.map((task) => [task.id, task]));

export const isClosed = (task: TaskView): boolean =>
  task.status === 'done' || task.status === 'cancelled';

/**
 * The cards `task` waits on that have not reached the gate. A dependency this board does not hold
 * (a card of another project on a project board) is left out: the hub judges it when a start is
 * asked for.
 */
export const openDependencies = (
  task: TaskView,
  cards: CardIndex,
  gate: DependencyGate,
): Array<TaskView> =>
  task.dependsOn.flatMap((id) => {
    const dependency = cards.get(id);
    return dependency === undefined || meetsGate(dependency.status, gate) ? [] : [dependency];
  });

/** A queued card with nothing in its way. */
export const isReady = (task: TaskView, cards: CardIndex, gate: DependencyGate): boolean =>
  task.status === 'queued' && openDependencies(task, cards, gate).length === 0;

/** The cards that wait on `id`. */
export const dependentsOf = (id: number, tasks: ReadonlyArray<TaskView>): Array<TaskView> =>
  tasks.filter((task) => task.dependsOn.includes(id));

/** How many cards still waiting on `task` (open ones: not done, not cancelled) it will unlock. */
export const unlockCount = (task: TaskView, tasks: ReadonlyArray<TaskView>): number =>
  dependentsOf(task.id, tasks).filter((dependent) => !isClosed(dependent)).length;

export interface Chain {
  /** Every card `id` waits on, directly or through others. */
  readonly up: ReadonlySet<number>;
  /** Every card that waits on `id`, directly or through others. */
  readonly down: ReadonlySet<number>;
}

/** The transitive upstream and downstream cards of `id`; a cycle in the data cannot loop it. */
export const chainOf = (id: number, tasks: ReadonlyArray<TaskView>): Chain => {
  const cards = indexOf(tasks);
  const up = new Set<number>();
  const down = new Set<number>();
  const walk = (from: number, seen: Set<number>, next: (card: number) => Array<number>): void => {
    for (const card of next(from)) {
      if (!seen.has(card) && card !== id) {
        seen.add(card);
        walk(card, seen, next);
      }
    }
  };
  walk(id, up, (card) => cards.get(card)?.dependsOn ?? []);
  walk(id, down, (card) => dependentsOf(card, tasks).map((task) => task.id));
  return { up, down };
};

/** Open cards that wait on one of the cards `id` waits on: work that can run alongside it. */
export const runsInParallel = (id: number, tasks: ReadonlyArray<TaskView>): Array<TaskView> => {
  const self = tasks.find((task) => task.id === id);
  if (self === undefined || self.dependsOn.length === 0) {
    return [];
  }
  return tasks.filter(
    (task) =>
      task.id !== id &&
      !isClosed(task) &&
      task.dependsOn.some((dependency) => self.dependsOn.includes(dependency)),
  );
};

/**
 * The cards on the way from `from` back to `to` along "waits on" edges, when making `to` wait on
 * `from` would close a loop: [from, ..., to]. Null when it would not.
 */
export const loopPath = (
  from: number,
  to: number,
  tasks: ReadonlyArray<TaskView>,
): Array<number> | null => {
  const cards = indexOf(tasks);
  const visit = (at: number, seen: Set<number>): Array<number> | null => {
    if (at === to) {
      return [at];
    }
    if (seen.has(at)) {
      return null;
    }
    seen.add(at);
    for (const next of cards.get(at)?.dependsOn ?? []) {
      const rest = visit(next, seen);
      if (rest !== null) {
        return [at, ...rest];
      }
    }
    return null;
  };
  return visit(from, new Set());
};

export interface ColumnCards {
  readonly group: Group;
  /** The cards of each status in the group, in the order the column shows them. */
  readonly byStatus: ReadonlyArray<{ status: TaskStatus; cards: Array<TaskView> }>;
  readonly count: number;
}

/** Waiting-on-Patrick cards head their status; the rest keep the order of their ids. */
const columnOrder = (a: TaskView, b: TaskView): number =>
  Number(isWaiting(b)) - Number(isWaiting(a)) || a.id - b.id;

/** The cards split into the six columns, each column into its statuses. */
export const columnsOf = (tasks: ReadonlyArray<TaskView>): Array<ColumnCards> =>
  groups.map((group) => {
    const byStatus = group.statuses.map((status) => ({
      status,
      cards: tasks.filter((task) => task.status === status).sort(columnOrder),
    }));
    return { group, byStatus, count: byStatus.reduce((sum, part) => sum + part.cards.length, 0) };
  });

/** How many cards of each of the two closed statuses. */
export const closedCounts = (
  tasks: ReadonlyArray<TaskView>,
): { done: number; cancelled: number } => ({
  done: tasks.filter((task) => task.status === 'done').length,
  cancelled: tasks.filter((task) => task.status === 'cancelled').length,
});

/** Done and cancelled cards, the most recently closed first. */
export const closedNewestFirst = (tasks: ReadonlyArray<TaskView>): Array<TaskView> =>
  tasks
    .filter(isClosed)
    .sort((a, b) => Date.parse(b.statusChangedAt) - Date.parse(a.statusChangedAt) || b.id - a.id);

export interface PlanProgress {
  readonly plan: BoardPlanView;
  readonly cards: Array<TaskView>;
  readonly done: number;
  /** Cards that count toward the plan: everything but the cancelled. */
  readonly total: number;
}

export const planProgress = (
  plans: ReadonlyArray<BoardPlanView>,
  tasks: ReadonlyArray<TaskView>,
): Array<PlanProgress> =>
  plans.map((plan) => {
    const cards = tasks.filter((task) => task.planId === plan.id);
    return {
      plan,
      cards,
      done: cards.filter((task) => task.status === 'done').length,
      total: cards.filter((task) => task.status !== 'cancelled').length,
    };
  });

export interface Lane {
  /** The project's id; null is the No project lane. */
  readonly projectId: number | null;
  readonly cards: Array<TaskView>;
}

/**
 * The global board's rows: one lane per project that has cards, in the order `projectIds` gives,
 * then the No project lane. Cards of a project not in the list still get a lane, after the known ones.
 */
export const lanesOf = (
  tasks: ReadonlyArray<TaskView>,
  projectIds: ReadonlyArray<number>,
): Array<Lane> => {
  const present = new Set(
    tasks.flatMap((task) => (task.projectId === null ? [] : [task.projectId])),
  );
  const ordered = [
    ...projectIds.filter((id) => present.has(id)),
    ...[...present].filter((id) => !projectIds.includes(id)).sort((a, b) => a - b),
  ];
  return [
    ...ordered.map((projectId) => ({
      projectId,
      cards: tasks.filter((task) => task.projectId === projectId),
    })),
    { projectId: null, cards: tasks.filter((task) => task.projectId === null) },
  ];
};

export interface StepsProgress {
  readonly done: number;
  readonly total: number;
  /** The first step not ticked: what the worker is on now. */
  readonly current: TaskTodoView | null;
}

/** A card's steps in their order, and how far through them the worker is. */
export const stepsOf = (taskId: number, todos: ReadonlyArray<TaskTodoView>): Array<TaskTodoView> =>
  todos
    .filter((todo) => todo.taskId === taskId)
    .sort((a, b) => a.position - b.position || a.id - b.id);

export const stepsProgress = (steps: ReadonlyArray<TaskTodoView>): StepsProgress => ({
  done: steps.filter((step) => step.done).length,
  total: steps.length,
  current: steps.find((step) => !step.done) ?? null,
});

/** The lines of `theirs` that are not in `base`: what the other writer added to the notes. */
export const addedLines = (base: string, theirs: string): Array<string> => {
  const known = new Set(base.split('\n').map((line) => line.trimEnd()));
  return theirs
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line !== '' && !known.has(line));
};
