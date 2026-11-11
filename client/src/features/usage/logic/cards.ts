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

const figuresOf = (
  totals: Pick<UsageTotals, 'tokens' | 'secs'>,
  per: TokensPerPercent | null,
): Array<CardFigure> => [
  { label: 'Tokens', value: formatUsageTokens(totals.tokens) },
  { label: 'Of week', value: formatWeekShare(totals.tokens, per) ?? 'learning' },
  { label: 'Time', value: formatUsageSecs(totals.secs) },
];

export const agentCard = (row: AgentUsageRow, per: TokensPerPercent | null): CardModel => {
  const { reviewer } = row;
  return {
    key: row.key,
    name: row.name,
    agent: row,
    chip: null,
    figures: figuresOf(row, per),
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

export const chatCard = (row: ChatUsageRow, per: TokensPerPercent | null): CardModel => ({
  key: row.key,
  name: row.name,
  agent: null,
  chip: chatStatusChip(row.status),
  figures: figuresOf(row, per),
  reviewer: null,
});

export const taskCard = (row: TaskUsageRow, per: TokensPerPercent | null): CardModel => ({
  key: row.key,
  name: row.name,
  agent: null,
  chip: taskStatusChip(row.status, row.blockedBy),
  figures: figuresOf(row, per),
  reviewer: null,
});

export const planCard = (row: PlanUsageRow, per: TokensPerPercent | null): CardModel => ({
  key: row.key,
  name: row.name,
  agent: null,
  chip: planStatusChip(row.status),
  figures: figuresOf(row, per),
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
