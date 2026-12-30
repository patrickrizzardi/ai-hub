import type { AgentUsageRow } from '@shared/validation/UsageStats';

import type { SortKind, SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';

import { perRunValue } from './perRun';

export const agentColumns = [
  'name',
  'runs',
  'tokens',
  'ofWeek',
  'secs',
  'secsPerRun',
  'tokensPerRun',
  'tokensMedian',
  'tokensP95',
  'secsMedian',
  'secsP95',
  'cost',
  'findings',
  'perRun',
  'foundAny',
  'rounds',
] as const;

export type AgentColumn = (typeof agentColumns)[number];

export const agentColumnKind = (column: AgentColumn): SortKind =>
  column === 'name' ? 'text' : 'number';

const sortValues: Readonly<Record<AgentColumn, (row: AgentUsageRow) => number | string | null>> = {
  name: (row) => row.name,
  runs: (row) => row.runs,
  tokens: (row) => row.tokens,
  ofWeek: (row) => row.tokens,
  secs: (row) => row.secs,
  secsPerRun: (row) => row.secsPerRun,
  tokensPerRun: (row) => row.tokensPerRun,
  tokensMedian: (row) => perRunValue(row, 'tokensMedian'),
  tokensP95: (row) => perRunValue(row, 'tokensP95'),
  secsMedian: (row) => perRunValue(row, 'secsMedian'),
  secsP95: (row) => perRunValue(row, 'secsP95'),
  cost: (row) => row.costMicros,
  findings: (row) => row.reviewer?.findings ?? null,
  perRun: (row) => row.reviewer?.perRun ?? null,
  foundAny: (row) => row.reviewer?.foundAny ?? null,
  rounds: (row) => row.reviewer?.rounds ?? null,
};

export const agentSortValue = (row: AgentUsageRow, column: AgentColumn): number | string | null =>
  sortValues[column](row);

export const sortAgentRows = (
  rows: ReadonlyArray<AgentUsageRow>,
  sort: SortState,
): Array<AgentUsageRow> => {
  const column = agentColumns.find((one) => one === sort.key) ?? 'tokens';
  return sortRows(
    rows,
    (row) => agentSortValue(row, column) ?? Number.NaN,
    agentColumnKind(column),
    sort.direction,
  );
};

export type AgentFilter = 'all' | 'reviewers' | AgentUsageRow['model'];

const agentFilters: ReadonlyArray<AgentFilter> = [
  'all',
  'reviewers',
  'opus',
  'sonnet',
  'haiku',
  'fable',
];

export const agentFilterOf = (word: string): AgentFilter =>
  agentFilters.find((filter) => filter === word) ?? 'all';

export const passesAgentFilter = (row: AgentUsageRow, filter: AgentFilter): boolean => {
  if (filter === 'all') {
    return true;
  }
  if (filter === 'reviewers') {
    return row.reviewer !== null;
  }
  return row.model === filter;
};

export const filterAgentRows = (
  rows: ReadonlyArray<AgentUsageRow>,
  filter: AgentFilter,
  query: string,
): Array<AgentUsageRow> => {
  const words = query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      passesAgentFilter(row, filter) && (words === '' || row.name.toLowerCase().includes(words)),
  );
};
