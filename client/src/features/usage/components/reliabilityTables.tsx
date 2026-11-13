import type {
  ReliabilityErrorKind,
  ReliabilityRow,
  ReliabilityTerminal,
} from '@shared/validation/UsageTabs';

import type { AgentInfos } from '../logic/agentInfos';
import {
  errorKindColumns,
  kindKey,
  kindName,
  reliabilityChips,
  reliabilityColumns,
  terminalColumns,
  terminalKey,
  terminalName,
} from '../logic/reliability';
import { AgentName } from './ModelChip';
import type { TabTableSpec } from './TabTable';

/*
 * The Reliability tab's three tables as `TabTableSpec`s (docs/mockups/usage.html, `tabReliability`):
 * how each agent's runs ended, the error kinds of the failed and stalled runs, and the terminal
 * reasons. The columns, chips and wording are `logic/reliability.ts`; this adds how a row's name is drawn.
 */

export const agentSpec = (agents: AgentInfos): TabTableSpec<ReliabilityRow> => ({
  id: 'reliability-agent',
  title: 'Per agent',
  sub: 'How each agent’s runs ended (runs.outcome) and how long they took.',
  searchNoun: 'agents',
  columns: reliabilityColumns,
  chips: reliabilityChips(agents),
  sort: { key: 'runs', direction: 'desc' },
  rowKey: (row) => row.key,
  rowName: (row) => row.name,
  nameCell: (row) => <AgentName name={row.name} info={agents?.get(row.key)} />,
  empty: 'No run started in this range.',
});

export const kindSpec: TabTableSpec<ReliabilityErrorKind> = {
  id: 'reliability-kind',
  title: 'Error kinds',
  sub: 'Why failed and stalled runs ended, as the hub classifies them (runs.errorKind).',
  searchNoun: 'error kinds',
  columns: errorKindColumns,
  chips: [{ id: 'all', label: 'All' }],
  sort: { key: 'runs', direction: 'desc' },
  rowKey: kindKey,
  rowName: kindName,
  searchText: (row) => `${kindName(row)} ${row.meaning ?? ''} ${row.agents.join(' ')}`,
  nameCell: (row) => <b className="font-mono font-medium">{kindName(row)}</b>,
  empty: 'No run failed or stalled in this range.',
};

export const terminalSpec: TabTableSpec<ReliabilityTerminal> = {
  id: 'reliability-terminal',
  title: 'Terminal reasons',
  sub: 'How each run’s last result says it ended (usage.terminalReason). A run with no result has no usage row for its last call.',
  searchNoun: null,
  columns: terminalColumns,
  chips: [{ id: 'all', label: 'All' }],
  sort: { key: 'runs', direction: 'desc' },
  rowKey: terminalKey,
  rowName: terminalName,
  nameCell: (row) => <b className="font-mono font-medium">{terminalName(row)}</b>,
  empty: 'No run ended in this range.',
};
