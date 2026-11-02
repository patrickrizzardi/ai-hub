import type {
  BoardPlanView,
  BoardView,
  TaskTodoRemoved,
  TaskTodoView,
  TaskView,
} from '@shared/validation/Board';

/*
 * The board cache's rules, with no React and no network in them: which cards a board holds, how a
 * pushed or answered row changes it, and how pushes that arrived during a read are laid over it.
 */

export type BoardScope =
  | { readonly kind: 'all' }
  | { readonly kind: 'project'; readonly projectId: number }
  | { readonly kind: 'none' };

export type BoardState = BoardView;

export const emptyBoard: BoardState = { plans: [], tasks: [], todos: [] };

/** The query string a board is read with: none for the global board, `project=none` for the lane. */
export const scopeQuery = (scope: BoardScope): string => {
  if (scope.kind === 'all') {
    return '';
  }
  return `?project=${scope.kind === 'none' ? 'none' : scope.projectId}`;
};

/** A stable text for a scope, the part of a cache key that tells boards apart. */
export const scopeId = (scope: BoardScope): string =>
  scope.kind === 'project' ? `project:${scope.projectId}` : scope.kind;

export const scopeFromId = (id: string): BoardScope | null => {
  if (id === 'all' || id === 'none') {
    return { kind: id };
  }
  const match = /^project:(\d+)$/.exec(id);
  return match?.[1] === undefined ? null : { kind: 'project', projectId: Number(match[1]) };
};

/** Whether a board of `scope` holds something that belongs to `projectId`. */
export const scopeHolds = (scope: BoardScope, projectId: number | null): boolean => {
  if (scope.kind === 'all') {
    return true;
  }
  return scope.kind === 'none' ? projectId === null : projectId === scope.projectId;
};

export type BoardPush =
  | { readonly kind: 'task'; readonly row: TaskView }
  | { readonly kind: 'taskTodo'; readonly row: TaskTodoView }
  | { readonly kind: 'taskTodoRemoved'; readonly row: TaskTodoRemoved }
  | { readonly kind: 'boardPlan'; readonly row: BoardPlanView };

const boardKinds: ReadonlySet<string> = new Set([
  'task',
  'taskTodo',
  'taskTodoRemoved',
  'boardPlan',
]);

/** Narrows a rowUpdated message to the four kinds the board owns. */
export const isBoardPush = (message: { readonly kind: string }): message is BoardPush =>
  boardKinds.has(message.kind);

const upsert = <Row extends { id: number }>(list: ReadonlyArray<Row>, row: Row): Array<Row> =>
  list.some((held) => held.id === row.id)
    ? list.map((held) => (held.id === row.id ? row : held))
    : [...list, row];

const applyTask = (state: BoardState, scope: BoardScope, row: TaskView): BoardState => {
  const held = state.tasks.find((task) => task.id === row.id);
  if (held !== undefined && held.version > row.version) {
    return state;
  }
  if (!scopeHolds(scope, row.projectId)) {
    // the card moved to another project: it leaves this board, and so do its steps
    return held === undefined
      ? state
      : {
          ...state,
          tasks: state.tasks.filter((task) => task.id !== row.id),
          todos: state.todos.filter((todo) => todo.taskId !== row.id),
        };
  }
  return { ...state, tasks: upsert(state.tasks, row) };
};

const applyTodo = (state: BoardState, row: TaskTodoView): BoardState => {
  if (!state.tasks.some((task) => task.id === row.taskId)) {
    return state;
  }
  const held = state.todos.find((todo) => todo.id === row.id);
  // a step has no version; its update time orders two copies of it
  if (held !== undefined && Date.parse(held.updatedAt) > Date.parse(row.updatedAt)) {
    return state;
  }
  return { ...state, todos: upsert(state.todos, row) };
};

const applyPlan = (state: BoardState, scope: BoardScope, row: BoardPlanView): BoardState => {
  const held = state.plans.find((plan) => plan.id === row.id);
  if (held !== undefined && held.version > row.version) {
    return state;
  }
  if (!scopeHolds(scope, row.projectId)) {
    return held === undefined
      ? state
      : { ...state, plans: state.plans.filter((plan) => plan.id !== row.id) };
  }
  return { ...state, plans: upsert(state.plans, row) };
};

/**
 * One row, pushed by the socket or answered by a write, laid over the board. A row older than the
 * one held (a lower version, or an earlier update time for a step) changes nothing, so a push that
 * lost a race with a newer answer is dropped. The same state comes back when nothing changed.
 */
export const applyPush = (state: BoardState, scope: BoardScope, push: BoardPush): BoardState => {
  switch (push.kind) {
    case 'task':
      return applyTask(state, scope, push.row);
    case 'taskTodo':
      return applyTodo(state, push.row);
    case 'taskTodoRemoved': {
      const { id } = push.row;
      return state.todos.some((todo) => todo.id === id)
        ? { ...state, todos: state.todos.filter((todo) => todo.id !== id) }
        : state;
    }
    case 'boardPlan':
      return applyPlan(state, scope, push.row);
    default:
      return state;
  }
};

/**
 * A board read from the server with the pushes that arrived while the read was out laid over it,
 * in the order they came. The read may have been built before or after any of them; versions
 * decide, and a removal that the read still holds is applied again.
 */
export const settleLoad = (
  loaded: BoardState,
  scope: BoardScope,
  queued: ReadonlyArray<BoardPush>,
): BoardState => queued.reduce((state, push) => applyPush(state, scope, push), loaded);
