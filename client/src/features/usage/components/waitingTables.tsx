import type { WaitingBlock, WaitingRow } from '@shared/validation/UsageCards';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';

import type { AgentInfos } from '../logic/agentInfos';
import { blockChips, blockColumns, blockKey, planChips, waitingColumns } from '../logic/waiting';
import { AgentName } from './ModelChip';
import type { TabTableSpec } from './TabTable';

/*
 * The Waiting tab's three tables as `TabTableSpec`s (docs/mockups/usage.html, `tabWaiting`): the time
 * each worker's and each plan's cards spent in each status, and every block. The columns, chips and
 * wording are `logic/waiting.ts`; this adds how a row's name is drawn.
 */

export const workerSpec = (agents: AgentInfos): TabTableSpec<WaitingRow> => ({
  id: 'waiting-worker',
  title: 'Per worker',
  sub: 'Time per card in each status, for the cards each worker was assigned.',
  searchNoun: 'workers',
  columns: waitingColumns('worker'),
  chips: [{ id: 'all', label: 'All' }],
  sort: { key: 'cards', direction: 'desc' },
  rowKey: (row) => row.key,
  rowName: (row) => row.name,
  nameCell: (row) => <AgentName name={row.name} info={agents?.get(row.key)} />,
  empty: 'No card had time in this range.',
});

export const planSpec: TabTableSpec<WaitingRow> = {
  id: 'waiting-plan',
  title: 'Per plan',
  sub: 'The same, for each plan’s cards.',
  searchNoun: 'plans',
  columns: waitingColumns('plan'),
  chips: planChips,
  sort: { key: 'cycle_avg', direction: 'desc' },
  rowKey: (row) => row.key,
  rowName: (row) => row.name,
  nameCell: (row) => <b className="max-w-[340px] truncate font-medium">{row.name}</b>,
  empty: 'No card had time in this range.',
};

const WaitingNow = (): ReactElement => (
  <Badge size="sm" tone="warn">
    Waiting now
  </Badge>
);

/** `more` is how many shorter blocks the server left out of its 200. */
export const blockSpec = (more: number): TabTableSpec<WaitingBlock> => ({
  id: 'waiting-block',
  title: 'Blocks, longest first',
  sub: `Every time a card was blocked, whom it waited on, and the reason given when it was blocked.${
    more > 0 ? ` The longest 200 are listed; ${more} shorter ones are not.` : ''
  }`,
  searchNoun: 'blocks',
  columns: blockColumns,
  chips: blockChips,
  sort: { key: 'waited', direction: 'desc' },
  rowKey: blockKey,
  rowName: (row) => row.task.title,
  searchText: (row) => `${row.task.title} ${row.plan ?? ''} ${row.reason ?? ''}`,
  nameCell: (row) => <b className="max-w-[340px] truncate font-medium">{row.task.title}</b>,
  chip: (row) => (row.open ? <WaitingNow /> : null),
  empty: 'No card was blocked in this range.',
});
