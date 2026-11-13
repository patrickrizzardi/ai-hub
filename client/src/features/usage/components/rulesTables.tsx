import type { UsagePicker } from '@shared/validation/UsagePicker';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';

import type { AgentInfos } from '../logic/agentInfos';
import type { PickerAgentRow, RuleRow } from '../logic/rules';
import {
  agentColumns,
  pickerAgentChips,
  ruleChips,
  ruleColumns,
  ruleSub,
  triggers,
} from '../logic/rules';
import { AgentName } from './ModelChip';
import type { TabTableSpec } from './TabTable';

/*
 * The Rules and picker tab's two tables as `TabTableSpec`s (docs/mockups/usage.html, `tabRules`):
 * the picker's calls per agent, and what each rule costs and earns. The columns, chips and wording
 * are `logic/rules.ts`; this adds how a name and a trigger chip are drawn.
 */

export const pickerAgentSpec = (agents: AgentInfos): TabTableSpec<PickerAgentRow> => ({
  id: 'rules-agent',
  title: 'Picker calls per agent',
  sub: 'Each call reads the message and the agent’s relevance rules, names and descriptions only, and picks the ones that apply. Calls of agents that have since been deleted are one row of their own.',
  searchNoun: 'agents',
  columns: agentColumns,
  chips: pickerAgentChips(agents),
  sort: { key: 'calls', direction: 'desc' },
  rowKey: (row) => row.key,
  rowName: (row) => row.label,
  nameCell: (row) => <AgentName name={row.label} info={agents?.get(row.key)} />,
  empty: 'The picker made no call in this range.',
});

const TriggerChip = ({ row }: { readonly row: RuleRow }): ReactElement => {
  const trigger = triggers[row.trigger];
  return (
    <Tooltip content={trigger.tip}>
      <Badge size="sm" tone={trigger.tone}>
        {trigger.label}
      </Badge>
    </Tooltip>
  );
};

export const ruleSpec = (data: UsagePicker): TabTableSpec<RuleRow> => ({
  id: 'rules-rule',
  title: 'Rule effectiveness',
  sub: ruleSub,
  searchNoun: 'rules',
  columns: ruleColumns,
  chips: ruleChips(data.neverPicked),
  sort: { key: 'tokensAdded', direction: 'desc' },
  rowKey: (row) => row.key,
  rowName: (row) => row.name,
  searchText: (row) => `${row.name} ${triggers[row.trigger].label} ${row.globs.join(' ')}`,
  nameCell: (row) => <b className="max-w-[340px] truncate font-medium">{row.name}</b>,
  chip: (row) => <TriggerChip row={row} />,
  empty: 'You have no rule yet.',
});
