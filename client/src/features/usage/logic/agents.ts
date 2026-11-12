import type { AgentUsageRow } from '@shared/validation/UsageStats';

import type { SortKind, SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';

import { perRunValue } from './perRun';

/*
 * The Agents lens's list: which rows the search and the filter chip keep, and their order
 * (docs/design/ui-standards.md: numbers sort by value and start high to low, text A to Z). A figure
 * the row does not have, such as a reviewer column on an agent that never reviewed, sorts last in
 * either direction.
 */

export const agentColumns = [
  'name',
  'runs',
  'tokens',
  // "Of week" is tokens over the estimate, so it orders as tokens do; its own key marks its header
  'ofWeek',
  'secs',
  'secsPerRun',
  // the per-run variants the Columns menu offers (perRun.ts); the average tokens are tokensPerRun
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

/** The value a column sorts by; null for a figure the row does not have. */
export const agentSortValue = (row: AgentUsageRow, column: AgentColumn): number | string | null =>
  sortValues[column](row);

/** The rows in the column's order; ties keep the server's order (most tokens first). */
export const sortAgentRows = (
  rows: ReadonlyArray<AgentUsageRow>,
  sort: SortState,
): Array<AgentUsageRow> => {
  const column = agentColumns.find((one) => one === sort.key) ?? 'tokens';
  // a missing figure becomes NaN, which the shared comparison keeps at the bottom both ways
  return sortRows(
    rows,
    (row) => agentSortValue(row, column) ?? Number.NaN,
    agentColumnKind(column),
    sort.direction,
  );
};

/** The filter chips: everything, the reviewers, or one model. */
export type AgentFilter = 'all' | 'reviewers' | AgentUsageRow['model'];

const agentFilters: ReadonlyArray<AgentFilter> = [
  'all',
  'reviewers',
  'opus',
  'sonnet',
  'haiku',
  'fable',
];

/** A stored chip name as a filter; anything unknown is "all". */
export const agentFilterOf = (word: string): AgentFilter =>
  agentFilters.find((filter) => filter === word) ?? 'all';

/** Whether a row passes the chip: a reviewer is an agent with reviewer figures. */
export const passesAgentFilter = (row: AgentUsageRow, filter: AgentFilter): boolean => {
  if (filter === 'all') {
    return true;
  }
  if (filter === 'reviewers') {
    return row.reviewer !== null;
  }
  return row.model === filter;
};

/** The rows the chip and the search keep; the search matches the agent's name in any case. */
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
