import type { EfficiencyMiss, EfficiencyRow, EfficiencyView } from '@shared/validation/UsageTabs';

import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';

import type { AgentInfos } from '../logic/agentInfos';
import {
  efficiencyChips,
  efficiencyColumns,
  missColumns,
  missReasonInfo,
} from '../logic/efficiency';
import { AgentName } from './ModelChip';
import type { TabTableSpec } from './TabTable';

/*
 * The Efficiency tab's two tables as `TabTableSpec`s (docs/mockups/usage.html, `tabEfficiency`): the
 * per-agent or per-model figures, and the cache misses by reason. The columns, chips and wording are
 * `logic/efficiency.ts`; this adds how a row's name is drawn.
 */

const Unexpected = (): ReactElement => (
  <Badge size="sm" tone="warn">
    Unexpected
  </Badge>
);

export const efficiencySpec = (
  view: EfficiencyView,
  agents: AgentInfos,
): TabTableSpec<EfficiencyRow> => ({
  id: `efficiency-${view}`,
  title: view === 'model' ? 'Per model' : 'Per agent',
  sub: 'Cache use, requests, time on the API and context, from each request’s record and each result’s usage row.',
  searchNoun: view === 'model' ? 'models' : 'agents',
  columns: efficiencyColumns(view),
  chips: efficiencyChips(view, agents),
  sort: { key: 'tokens', direction: 'desc' },
  rowKey: (row) => row.key,
  rowName: (row) => row.name,
  nameCell: (row) => (
    <AgentName name={row.name} info={view === 'agent' ? agents?.get(row.key) : undefined} />
  ),
  empty: 'Nothing in this range.',
});

export const missSpec: TabTableSpec<EfficiencyMiss> = {
  id: 'efficiency-misses',
  title: 'Cache misses by reason',
  sub: 'Every request that wrote the cache again, by the reason the hub’s detector gave.',
  searchNoun: null,
  columns: missColumns,
  chips: [{ id: 'all', label: 'All' }],
  sort: { key: 'tokens', direction: 'desc' },
  rowKey: (row) => row.reason,
  rowName: (row) => missReasonInfo[row.reason].name,
  nameCell: (row) => <b className="font-medium">{missReasonInfo[row.reason].name}</b>,
  chip: (row) => (row.reason === 'unexplained' ? <Unexpected /> : null),
  empty: 'Nothing in this range.',
};
