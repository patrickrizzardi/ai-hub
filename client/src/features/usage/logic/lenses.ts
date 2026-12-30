import type {
  ChatUsageRow,
  PlanUsageRow,
  TaskUsageRow,
  UsageTotals,
} from '@shared/validation/UsageStats';

import type { SortKind, SortState } from '@/lib/sort';
import { compareCells } from '@/lib/sort';

import { chatStatusChip, planStatusChip, taskStatusChip } from './format';
import { isPerRunKey, perRunKeys, perRunValue } from './perRun';

export interface ChipLabel {
  readonly value: string;
  readonly label: string;
  readonly tip?: string;
}

export interface LensChip<Row> extends ChipLabel {
  readonly keeps: (row: Row) => boolean;
}

export interface LensSpec<Row, Column extends string> {
  readonly columns: ReadonlyArray<Column>;
  readonly kind: (column: Column) => SortKind;
  readonly value: (row: Row, column: Column) => number | string | null;
  readonly chips: ReadonlyArray<LensChip<Row>>;
  readonly searchText: (row: Row) => ReadonlyArray<string | null>;
}

const textColumns: ReadonlySet<string> = new Set(['name', 'plan', 'status']);

const kindOf = (column: string): SortKind => (textColumns.has(column) ? 'text' : 'number');

export const chatColumns = [
  'name',
  'subAgents',
  'tokens',
  'ofWeek',
  'secs',
  'status',
  ...perRunKeys,
  'cost',
] as const;
export type ChatColumn = (typeof chatColumns)[number];

export const taskColumns = [
  'name',
  'plan',
  'rounds',
  'findings',
  'tokens',
  'ofWeek',
  'secs',
  'status',
  ...perRunKeys,
  'cost',
] as const;
export type TaskColumn = (typeof taskColumns)[number];

export const planColumns = [
  'name',
  'tasks',
  'tokens',
  'ofWeek',
  'secs',
  'status',
  ...perRunKeys,
  'cost',
] as const;
export type PlanColumn = (typeof planColumns)[number];

const shared = (
  row: ChatUsageRow | TaskUsageRow | PlanUsageRow,
  column: string,
): number | string | null => {
  if (isPerRunKey(column)) {
    return perRunValue(row, column);
  }
  switch (column) {
    case 'name':
      return row.name;
    case 'tokens':
    case 'ofWeek':
      return row.tokens;
    case 'secs':
      return row.secs;
    case 'cost':
      return row.costMicros;
    default:
      return null;
  }
};

export const chatSpec: LensSpec<ChatUsageRow, ChatColumn> = {
  columns: chatColumns,
  kind: kindOf,
  value: (row, column) => {
    if (column === 'subAgents') {
      return row.subAgents;
    }
    if (column === 'status') {
      return chatStatusChip(row.status)?.label ?? null;
    }
    return shared(row, column);
  },
  chips: [
    {
      value: 'all',
      label: 'All',
      keeps: () => true,
    },
    {
      value: 'planning',
      label: 'Planning',
      tip: 'Chats that wrote a plan',
      keeps: (row) => row.sequence !== null,
    },
    {
      value: 'other',
      label: 'Other chats',
      tip: 'Chats that wrote no plan',
      keeps: (row) => row.sequence === null,
    },
    {
      value: 'running',
      label: 'Running now',
      keeps: (row) => row.status === 'running',
    },
  ],
  searchText: (row) => [row.name],
};

export const taskSpec: LensSpec<TaskUsageRow, TaskColumn> = {
  columns: taskColumns,
  kind: kindOf,
  value: (row, column) => {
    if (column === 'plan') {
      return row.plan;
    }
    if (column === 'rounds') {
      return row.rounds;
    }
    if (column === 'findings') {
      return row.findings;
    }
    if (column === 'status') {
      return taskStatusChip(row.status, row.blockedBy).label;
    }
    return shared(row, column);
  },
  chips: [
    { value: 'all', label: 'All', keeps: () => true },
    { value: 'done', label: 'Done', keeps: (row) => row.status === 'done' },
    {
      value: 'review',
      label: 'In review',
      keeps: (row) => taskStatusChip(row.status, row.blockedBy).label === 'In review',
    },
    {
      value: 'needsYou',
      label: 'Needs you',
      tip: 'Cards blocked on you',
      keeps: (row) => row.status === 'blocked' && row.blockedBy === 'owner',
    },
    {
      value: 'rounds3',
      label: '3 or more rounds',
      tip: 'Tasks the verifiers sent back at least twice',
      keeps: (row) => row.rounds >= 3,
    },
  ],
  searchText: (row) => [row.name, row.plan],
};

export const planSpec: LensSpec<PlanUsageRow, PlanColumn> = {
  columns: planColumns,
  kind: kindOf,
  value: (row, column) => {
    if (column === 'tasks') {
      return row.tasks;
    }
    if (column === 'status') {
      return planStatusChip(row.status).label;
    }
    return shared(row, column);
  },
  chips: [
    { value: 'all', label: 'All', keeps: () => true },
    {
      value: 'active',
      label: 'Active',
      keeps: (row) => planStatusChip(row.status).label === 'Active',
    },
    { value: 'done', label: 'Done', keeps: (row) => row.status === 'done' },
  ],
  searchText: (row) => [row.name],
};

export const sortKindOf = <Row, Column extends string>(
  spec: LensSpec<Row, Column>,
  key: string,
): SortKind => {
  const column = spec.columns.find((one) => one === key);
  return column === undefined ? 'number' : spec.kind(column);
};

export interface LensView {
  readonly sort: SortState;
  readonly filter: string;
  readonly query: string;
}

export interface AssembledLens<Row> {
  readonly rows: Array<Row>;
  readonly outside: UsageTotals | null;
  readonly counts: Readonly<Record<string, number>>;
}

const orderBy = <Row, Column extends string>(
  spec: LensSpec<Row, Column>,
  rows: ReadonlyArray<Row>,
  sort: SortState,
): Array<Row> => {
  const column = spec.columns.find((one) => one === sort.key);
  if (column === undefined) {
    return [...rows];
  }
  const kind = spec.kind(column);
  const present = rows.filter((row) => spec.value(row, column) !== null);
  const absent = rows.filter((row) => spec.value(row, column) === null);
  present.sort((a, b) =>
    compareCells(spec.value(a, column) ?? '', spec.value(b, column) ?? '', kind, sort.direction),
  );
  return [...present, ...absent];
};

export const assembleLens = <Row, Column extends string>(
  spec: LensSpec<Row, Column>,
  rows: ReadonlyArray<Row>,
  outside: UsageTotals,
  view: LensView,
): AssembledLens<Row> => {
  const chip = spec.chips.find((one) => one.value === view.filter) ?? spec.chips[0];
  const words = view.query.trim().toLowerCase();
  const kept = rows.filter(
    (row) =>
      (chip?.keeps(row) ?? true) &&
      (words === '' ||
        spec.searchText(row).some((text) => text?.toLowerCase().includes(words) === true)),
  );
  const ordered = orderBy(spec, kept, view.sort);
  const whole = (chip?.value ?? 'all') === 'all' && words === '';
  return {
    rows: ordered,
    outside: whole && outside.runs > 0 ? outside : null,
    counts: Object.fromEntries(
      spec.chips.map((one) => [one.value, rows.filter((row) => one.keeps(row)).length]),
    ),
  };
};

export const outsideRows: Readonly<
  Record<'chats' | 'tasks' | 'plans', { label: string; tip: string }>
> = {
  chats: {
    label: 'Outside any chat',
    tip: 'Verifier sessions and what they dispatched, which no chat holds. With this row the column adds up to the Tokens tile.',
  },
  tasks: {
    label: 'Outside any task',
    tip: 'Conductors, leaders (a leader’s own usage is the leader’s, not its cards’), planning and chats, and the turns of a worker that held no card in inProgress while its run lasted, a session that works a card without ever moving it among them, since the hub records nothing for it. A card’s worker is the agent whose session accepted it from the queue (only its assignee can), so a card sent back to the queue and accepted by another agent counts in both workers’ rows. A move by you, the hub, a leader or a conductor never makes the mover the worker: a card moved into work from backlog, parked, done or cancelled without an accept has no worker until it is queued and accepted again. The hub records no reassignment, so a card reassigned while in work stays with the agent that accepted it. A worker’s turn counts for the card it held in inProgress during its run, even when that turn sent the card to review. With this row the column adds up to the Tokens tile.',
  },
  plans: {
    label: 'Outside any plan',
    tip: 'Chats and tasks that belong to no plan. With this row the column adds up to the Tokens tile.',
  },
};
