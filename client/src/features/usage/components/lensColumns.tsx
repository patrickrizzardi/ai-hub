import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type { ChatUsageRow, PlanUsageRow, TaskUsageRow } from '@shared/validation/UsageStats';
import { formatUsdMicros } from '@/lib/duration';

import { weekShareTip } from '../logic/estimate';
import type { HasSpread } from '../logic/perRun';
import { perRunHeads, perRunKeys, perRunValue } from '../logic/perRun';
import {
  chatStatusChip,
  formatUsageSecs,
  formatUsageTokens,
  planStatusChip,
  taskStatusChip,
} from '../logic/format';
import type { ShareSegment } from '../logic/shares';
import { shareSegments } from '../logic/shares';
import type { TableColumn } from './LensTable';
import { NameCell, OfWeek } from './LensTable';
import { ShareBar } from './PlanShare';
import { StatusBadge } from './StatusBadge';

/*
 * Each lens's columns (docs/mockups/usage.html, `COLS`): the label, what the header's tooltip says,
 * and the cell. Tokens, time and cost are the figures the "outside" row fills; the muted cost
 * column is always last.
 */

const cost = <Row extends { readonly costMicros: number }>(): TableColumn<Row> => ({
  key: 'cost',
  label: 'Cost',
  sortable: true,
  number: true,
  slot: 'cost',
  tip: 'Estimated at API prices; your subscription is not billed per token',
  className: 'text-faint',
  cell: (row) => formatUsdMicros(row.costMicros),
});

/** The six per-run columns every lens offers in its Columns menu, off until it turns them on. */
const perRunColumns = <Row extends HasSpread>(): Array<TableColumn<Row>> =>
  perRunKeys.map((key) => {
    const head = perRunHeads[key];
    return {
      key,
      label: head.label,
      figure: head.figure,
      defaultOn: false,
      sortable: true,
      number: true,
      tip: head.tip,
      cell: (row: Row) => {
        const value = perRunValue(row, key);
        if (value === null) {
          return <span className="text-faint">·</span>;
        }
        return head.of === 'tokens' ? formatUsageTokens(value) : formatUsageSecs(value);
      },
    };
  });

/** The tokens, of week and time columns every lens has. */
const figures = <Row extends { readonly tokens: number; readonly secs: number }>(
  per: TokensPerPercent | null,
  secsTip: string,
  tokensTip?: string,
): [TableColumn<Row>, TableColumn<Row>, TableColumn<Row>] => [
  {
    key: 'tokens',
    label: 'Tokens',
    figure: { name: 'Tokens', stat: 'total' },
    sortable: true,
    number: true,
    slot: 'tokens',
    ...(tokensTip === undefined ? {} : { tip: tokensTip }),
    cell: (row) => formatUsageTokens(row.tokens),
  },
  {
    key: 'ofWeek',
    label: 'Of week',
    sortable: true,
    number: true,
    slot: 'ofWeek',
    tip: weekShareTip(per),
    className: 'text-dim',
    cell: (row) => <OfWeek tokens={row.tokens} per={per} />,
  },
  {
    key: 'secs',
    label: 'Time',
    figure: { name: 'Time', stat: 'total' },
    sortable: true,
    number: true,
    slot: 'secs',
    tip: secsTip,
    cell: (row) => formatUsageSecs(row.secs),
  },
];

export const chatTableColumns = (
  per: TokensPerPercent | null,
): Array<TableColumn<ChatUsageRow>> => [
  {
    key: 'name',
    label: 'Chat',
    sortable: true,
    cell: (row, open) => <NameCell name={row.name} open={open} />,
  },
  {
    key: 'subAgents',
    label: 'Sub-agents',
    sortable: true,
    number: true,
    tip: 'Runs in this range other than the chat’s own',
    cell: (row) => row.subAgents,
  },
  ...figures<ChatUsageRow>(
    per,
    'Agent time: every run’s wall time added, so runs side by side count twice',
  ),
  {
    key: 'status',
    label: 'Status',
    sortable: true,
    slot: 'status',
    cell: (row) => {
      const status = chatStatusChip(row.status);
      return status === null ? null : <StatusBadge chip={status} />;
    },
  },
  ...perRunColumns<ChatUsageRow>(),
  cost<ChatUsageRow>(),
];

export const taskTableColumns = (
  per: TokensPerPercent | null,
): Array<TableColumn<TaskUsageRow>> => [
  {
    key: 'name',
    label: 'Task',
    sortable: true,
    cell: (row, open) => <NameCell name={row.name} open={open} />,
  },
  {
    key: 'plan',
    label: 'Plan',
    sortable: true,
    className: 'text-dim',
    cell: (row) => row.plan ?? <span className="text-faint">·</span>,
  },
  {
    key: 'rounds',
    label: 'Rounds',
    sortable: true,
    number: true,
    tip: 'Review rounds the task took; each round is a fix by the worker and a pass by its verifiers',
    cell: (row) => row.rounds,
  },
  {
    key: 'findings',
    label: 'Findings',
    sortable: true,
    number: true,
    tip: 'Problems its verifiers reported, every round counted',
    cell: (row) => row.findings,
  },
  ...figures<TaskUsageRow>(per, 'Agent time: the worker and every verifier run added up'),
  {
    key: 'status',
    label: 'Status',
    sortable: true,
    slot: 'status',
    cell: (row) => <StatusBadge chip={taskStatusChip(row.status, row.blockedBy)} />,
  },
  ...perRunColumns<TaskUsageRow>(),
  cost<TaskUsageRow>(),
];

export const planTableColumns = (
  per: TokensPerPercent | null,
  colours: ReadonlyMap<string, string>,
): Array<TableColumn<PlanUsageRow>> => {
  const [tokens, ofWeek, secs] = figures<PlanUsageRow>(
    per,
    'Agent time across its tasks and planning chats',
    'Its tasks and its planning chats',
  );
  const segments = (row: PlanUsageRow): Array<ShareSegment> => shareSegments(row, colours);
  return [
    {
      key: 'name',
      label: 'Plan',
      sortable: true,
      cell: (row, open) => <NameCell name={row.name} open={open} />,
    },
    {
      key: 'tasks',
      label: 'Tasks',
      sortable: true,
      number: true,
      tip: 'Tasks with runs in this range',
      cell: (row) => row.tasks,
    },
    {
      key: 'share',
      label: 'Share by agent',
      sortable: false,
      cell: (row) => <ShareBar segments={segments(row)} />,
    },
    tokens,
    ofWeek,
    secs,
    {
      key: 'status',
      label: 'Status',
      sortable: true,
      slot: 'status',
      cell: (row) => <StatusBadge chip={planStatusChip(row.status)} />,
    },
    ...perRunColumns<PlanUsageRow>(),
    cost<PlanUsageRow>(),
  ];
};
