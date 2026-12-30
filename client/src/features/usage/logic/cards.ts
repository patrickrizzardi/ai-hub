import type {
  AgentUsageRow,
  ChatUsageRow,
  PlanUsageRow,
  TaskUsageRow,
  UsageLens,
  UsageTotals,
  WeekReport,
} from '@shared/validation/UsageStats';

import type { LineAgent } from './expansion';
import type { HasSpread, PerRunKey } from './perRun';
import { perRunHeads, perRunKeys, perRunValue } from './perRun';
import type { ColumnChoice } from './tableColumns';
import type { StatusChip } from './format';
import {
  chatStatusChip,
  formatUsageSecs,
  formatUsageTokens,
  formatWeekShare,
  planStatusChip,
  taskStatusChip,
} from './format';

export interface CardFigure {
  readonly label: string;
  readonly value: string;
}

export interface CardModel {
  readonly key: string;
  readonly name: string;
  readonly agent: LineAgent | null;
  readonly chip: StatusChip | null;
  readonly figures: Array<CardFigure>;
  readonly reviewer: Array<CardFigure> | null;
}

type PerRunColumn = readonly [column: string, key: PerRunKey];

const lensPerRun: ReadonlyArray<PerRunColumn> = perRunKeys.map((key) => [key, key]);

const agentPerRun: ReadonlyArray<PerRunColumn> = [
  ['tokensPerRun', 'tokensAvg'],
  ['tokensMedian', 'tokensMedian'],
  ['tokensP95', 'tokensP95'],
  ['secsMedian', 'secsMedian'],
  ['secsP95', 'secsP95'],
];

const perRunFigures = (
  row: HasSpread & { readonly tokensPerRun?: number },
  columns: ReadonlyArray<PerRunColumn>,
  choice: ColumnChoice,
): Array<CardFigure> =>
  columns
    .filter(([column]) => choice[column] === true)
    .map(([column, key]) => {
      const head = perRunHeads[key];
      const value = column === 'tokensPerRun' ? (row.tokensPerRun ?? null) : perRunValue(row, key);
      if (value === null) {
        return { label: head.label, value: '·' };
      }
      return {
        label: head.label,
        value: head.of === 'tokens' ? formatUsageTokens(value) : formatUsageSecs(value),
      };
    });

const figuresOf = (
  totals: Pick<UsageTotals, 'tokens' | 'secs'>,
  week: WeekReport | null,
  choice: ColumnChoice = {},
  extra: Array<CardFigure> = [],
): Array<CardFigure> => [
  ...[
    { column: 'tokens', label: 'Tokens', value: formatUsageTokens(totals.tokens) },
    {
      column: 'ofWeek',
      label: 'Of week',
      value: formatWeekShare(totals.tokens, week) ?? '—',
    },
    { column: 'secs', label: 'Time', value: formatUsageSecs(totals.secs) },
  ]
    .filter((figure) => choice[figure.column] !== false)
    .map(({ label, value }) => ({ label, value })),
  ...extra,
];

export const agentCard = (
  row: AgentUsageRow,
  week: WeekReport | null,
  choice: ColumnChoice = {},
): CardModel => {
  const { reviewer } = row;
  return {
    key: row.key,
    name: row.name,
    agent: row,
    chip: null,
    figures: figuresOf(row, week, choice, perRunFigures(row, agentPerRun, choice)),
    reviewer:
      reviewer === null
        ? null
        : [
            { label: 'Findings', value: String(reviewer.findings) },
            { label: 'Per run', value: reviewer.perRun?.toFixed(2) ?? '·' },
            {
              label: 'Found some',
              value: reviewer.foundAny === null ? '·' : `${Math.round(reviewer.foundAny * 100)}%`,
            },
            { label: 'Rounds', value: reviewer.rounds?.toFixed(1) ?? '·' },
          ],
  };
};

export const chatCard = (
  row: ChatUsageRow,
  week: WeekReport | null,
  choice: ColumnChoice = {},
): CardModel => ({
  key: row.key,
  name: row.name,
  agent: null,
  chip: chatStatusChip(row.status),
  figures: figuresOf(row, week, choice, perRunFigures(row, lensPerRun, choice)),
  reviewer: null,
});

export const taskCard = (
  row: TaskUsageRow,
  week: WeekReport | null,
  choice: ColumnChoice = {},
): CardModel => ({
  key: row.key,
  name: row.name,
  agent: null,
  chip: taskStatusChip(row.status, row.blockedBy),
  figures: figuresOf(row, week, choice, perRunFigures(row, lensPerRun, choice)),
  reviewer: null,
});

export const planCard = (
  row: PlanUsageRow,
  week: WeekReport | null,
  choice: ColumnChoice = {},
): CardModel => ({
  key: row.key,
  name: row.name,
  agent: null,
  chip: planStatusChip(row.status),
  figures: figuresOf(row, week, choice, perRunFigures(row, lensPerRun, choice)),
  reviewer: null,
});

export const outsideCard = (
  label: string,
  totals: UsageTotals,
  week: WeekReport | null,
): CardModel => ({
  key: 'outside',
  name: label,
  agent: null,
  chip: null,
  figures: figuresOf(totals, week),
  reviewer: null,
});

export interface SortOption {
  readonly key: string;
  readonly label: string;
  readonly text?: boolean;
}

export const phoneSortOptions: Readonly<Record<UsageLens, ReadonlyArray<SortOption>>> = {
  agents: [
    { key: 'runs', label: 'Runs' },
    { key: 'tokens', label: 'Tokens' },
    { key: 'secs', label: 'Time' },
    { key: 'secsPerRun', label: 'Time per run' },
    { key: 'cost', label: 'Cost' },
    { key: 'findings', label: 'Findings' },
    { key: 'perRun', label: 'Findings per run' },
    { key: 'foundAny', label: 'Found some' },
    { key: 'rounds', label: 'Rounds' },
    { key: 'name', label: 'Agent' },
  ],
  chats: [
    { key: 'subAgents', label: 'Sub-agents' },
    { key: 'tokens', label: 'Tokens' },
    { key: 'secs', label: 'Time' },
    { key: 'cost', label: 'Cost' },
    { key: 'name', label: 'Chat' },
  ],
  tasks: [
    { key: 'rounds', label: 'Rounds' },
    { key: 'findings', label: 'Findings' },
    { key: 'tokens', label: 'Tokens' },
    { key: 'secs', label: 'Time' },
    { key: 'cost', label: 'Cost' },
    { key: 'name', label: 'Task' },
  ],
  plans: [
    { key: 'tasks', label: 'Tasks' },
    { key: 'tokens', label: 'Tokens' },
    { key: 'secs', label: 'Time' },
    { key: 'cost', label: 'Cost' },
    { key: 'name', label: 'Plan' },
  ],
};

export const sortOptionsFor = (
  lens: UsageLens,
  choice: ColumnChoice,
): ReadonlyArray<SortOption> => {
  const columns = lens === 'agents' ? agentPerRun : lensPerRun;
  const turnedOn = columns
    .filter(([column]) => choice[column] === true)
    .map(([column, key]) => ({ key: column, label: perRunHeads[key].label }));
  const base = phoneSortOptions[lens];
  const at = base.findIndex((option) => option.key === 'cost');
  return [...base.slice(0, at), ...turnedOn, ...base.slice(at)];
};
