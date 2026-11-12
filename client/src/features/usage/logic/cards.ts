import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type {
  AgentUsageRow,
  ChatUsageRow,
  PlanUsageRow,
  TaskUsageRow,
  UsageLens,
  UsageTotals,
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

/*
 * The phone's cards (docs/mockups/usage.html, `cards()`): at 700px and under a table row becomes a
 * card with its name (and an agent's model chip) first, then tokens, of week and time, then a
 * reviewer's figures on a line of their own.
 */

export interface CardFigure {
  readonly label: string;
  readonly value: string;
}

export interface CardModel {
  readonly key: string;
  readonly name: string;
  /** An agent's model chip. */
  readonly agent: LineAgent | null;
  readonly chip: StatusChip | null;
  /** Tokens, of week and time. */
  readonly figures: Array<CardFigure>;
  /** An agent that reviews: findings, per run, found some and rounds. */
  readonly reviewer: Array<CardFigure> | null;
}

/** A per-run column of a card: its table column's key, and the figure of the row's spread it reads. */
type PerRunColumn = readonly [column: string, key: PerRunKey];

/** The per-run columns of Chats, Tasks and Plans, as the Columns menu names them. */
const lensPerRun: ReadonlyArray<PerRunColumn> = perRunKeys.map((key) => [key, key]);

/** Agents' average tokens per run is their own figure (tokensPerRun), and its average time is the Per run column. */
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

/** Tokens, of week and time as the table shows them (a column the Columns menu hid is left off), then the per-run figures turned on. */
const figuresOf = (
  totals: Pick<UsageTotals, 'tokens' | 'secs'>,
  per: TokensPerPercent | null,
  choice: ColumnChoice = {},
  extra: Array<CardFigure> = [],
): Array<CardFigure> => [
  ...[
    { column: 'tokens', label: 'Tokens', value: formatUsageTokens(totals.tokens) },
    {
      column: 'ofWeek',
      label: 'Of week',
      value: formatWeekShare(totals.tokens, per) ?? 'learning',
    },
    { column: 'secs', label: 'Time', value: formatUsageSecs(totals.secs) },
  ]
    .filter((figure) => choice[figure.column] !== false)
    .map(({ label, value }) => ({ label, value })),
  ...extra,
];

export const agentCard = (
  row: AgentUsageRow,
  per: TokensPerPercent | null,
  choice: ColumnChoice = {},
): CardModel => {
  const { reviewer } = row;
  return {
    key: row.key,
    name: row.name,
    agent: row,
    chip: null,
    figures: figuresOf(row, per, choice, perRunFigures(row, agentPerRun, choice)),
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
  per: TokensPerPercent | null,
  choice: ColumnChoice = {},
): CardModel => ({
  key: row.key,
  name: row.name,
  agent: null,
  chip: chatStatusChip(row.status),
  figures: figuresOf(row, per, choice, perRunFigures(row, lensPerRun, choice)),
  reviewer: null,
});

export const taskCard = (
  row: TaskUsageRow,
  per: TokensPerPercent | null,
  choice: ColumnChoice = {},
): CardModel => ({
  key: row.key,
  name: row.name,
  agent: null,
  chip: taskStatusChip(row.status, row.blockedBy),
  figures: figuresOf(row, per, choice, perRunFigures(row, lensPerRun, choice)),
  reviewer: null,
});

export const planCard = (
  row: PlanUsageRow,
  per: TokensPerPercent | null,
  choice: ColumnChoice = {},
): CardModel => ({
  key: row.key,
  name: row.name,
  agent: null,
  chip: planStatusChip(row.status),
  figures: figuresOf(row, per, choice, perRunFigures(row, lensPerRun, choice)),
  reviewer: null,
});

/** The row for runs that belong to no chat, task or plan: its tokens, of week and time only. */
export const outsideCard = (
  label: string,
  totals: UsageTotals,
  per: TokensPerPercent | null,
): CardModel => ({
  key: 'outside',
  name: label,
  agent: null,
  chip: null,
  figures: figuresOf(totals, per),
  reviewer: null,
});

export interface SortOption {
  readonly key: string;
  readonly label: string;
  /** Orders A to Z first, as the name does (a text column other than the name). */
  readonly text?: boolean;
}

/**
 * The Sort row that replaces the column headers: every figure column that sorts, then the name last
 * (the mockup's order). "Of week" orders as tokens do, and status and plan are not offered.
 */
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

/**
 * The Sort row for a lens with the per-run columns the Columns menu turned on: each is offered
 * before Cost, as the table has it, so a figure shown on a card can be sorted by.
 */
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
