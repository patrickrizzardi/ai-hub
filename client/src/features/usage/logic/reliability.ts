import type {
  ReliabilityErrorKind,
  ReliabilityRow,
  ReliabilityRun,
  ReliabilityTerminal,
  UsageReliability,
} from '@shared/validation/UsageTabs';

import type { AgentInfos } from './agentInfos';
import { agentChips } from './agentInfos';
import type { Chip, DataColumn } from './tableColumns';
import { figureColumns } from './tableColumns';

/*
 * The Reliability tab's tables as data (docs/mockups/usage.html, `tabReliability`): how each agent's
 * runs ended, why failed and stalled runs ended, and how each run's last result says it ended. Every
 * figure is the server's (shared/validation/UsageTabs.ts, `UsageReliabilitySchema`); where the
 * mockup's wording differed from that contract's, the text here follows the contract.
 */

/** The key and name of the row that holds the runs of sessions with no agent. */
export const NO_AGENT_KEY = 'no-agent';

/**
 * The per-agent table's rows: each agent's, then the runs of sessions with no agent as a row of
 * their own when there are any, so the rows add up to the runs the tiles count.
 */
export const reliabilityRows = (data: UsageReliability): Array<ReliabilityRow> => [
  ...data.rows,
  ...(data.noAgent.runs > 0 ? [{ key: NO_AGENT_KEY, name: 'No agent', ...data.noAgent }] : []),
];

/** An agent's runs that did not finish, in the newest the server lists (agent null: no agent). */
export const runsOfAgent = (
  runs: ReadonlyArray<ReliabilityRun>,
  key: string,
): Array<ReliabilityRun> =>
  runs.filter((run) => (key === NO_AGENT_KEY ? run.agentId === null : String(run.agentId) === key));

/** The runs of one error kind (null: the failed runs the hub did not classify). */
export const runsOfKind = (
  runs: ReadonlyArray<ReliabilityRun>,
  kind: ReliabilityErrorKind['kind'],
): Array<ReliabilityRun> =>
  runs.filter(
    (run) => (run.outcome === 'failed' || run.outcome === 'stalled') && run.errorKind === kind,
  );

/** What a row of runs that did not finish adds up to: every outcome but finished and running. */
export const unfinishedCount = (row: ReliabilityRow): number =>
  row.failed + row.stalled + row.stopped + row.interrupted;

/** The agent's main error kind, with how many others it had: "stall", "stall +2". */
export const mainErrorKind = (row: ReliabilityRow): string | null => {
  if (row.errorKind === null) {
    return null;
  }
  return row.otherKinds > 0 ? `${row.errorKind} +${row.otherKinds}` : row.errorKind;
};

const outcomes = [
  ['finished', 'Finished', 'The agent wrote its closing reply'],
  ['failed', 'Failed', 'An error ended it'],
  ['stalled', 'Stalled', 'The hub’s stall watchdog stopped it'],
  ['stopped', 'Stopped', 'A cancel stopped it: yours, or stop_agent'],
  ['interrupted', 'Interrupted', 'An interrupt stopped it to start the next run'],
] as const;

export const reliabilityTips = {
  errorRate: 'Failed and stalled runs over every run that ended',
  stopRate: 'Stopped and interrupted runs over every run that ended',
  runTime: 'From a run’s start to its end',
} as const;

/** The columns of the per-agent table, in the mockup's order. */
export const reliabilityColumns: Array<DataColumn<ReliabilityRow>> = [
  { key: 'name', label: 'Agent', format: 'text', value: (row) => row.name },
  { key: 'runs', label: 'Runs', format: 'count', value: (row) => row.runs },
  ...outcomes.map(([outcome, label, tip]): DataColumn<ReliabilityRow> => ({
    key: outcome,
    label,
    format: 'count',
    group: 'Ended',
    tip,
    value: (row) => row[outcome],
  })),
  {
    key: 'running',
    label: 'Running',
    format: 'count',
    defaultOn: false,
    tip: 'Runs still open',
    value: (row) => row.running,
  },
  {
    key: 'errorRate',
    label: 'Error rate',
    format: 'rate',
    tip: reliabilityTips.errorRate,
    value: (row) => row.errorRate,
  },
  {
    key: 'stopRate',
    label: 'Stop rate',
    format: 'rate',
    tip: reliabilityTips.stopRate,
    value: (row) => row.stopRate,
  },
  ...figureColumns<ReliabilityRow>({
    key: 'time',
    name: 'Run time',
    spread: (row) => row.runSecs,
    format: 'secs',
    on: ['avg', 'median', 'p95'],
    tip: 'from a run’s start to its end, over runs that ended',
  }),
  {
    key: 'kind',
    label: 'Main error kind',
    format: 'text',
    tip: 'Its most common error kind among failed and stalled runs; +n counts the other kinds',
    value: mainErrorKind,
  },
];

/** The per-agent table's chips: the agent chips, and the agents with a failed or stalled run. */
export const reliabilityChips = (agents: AgentInfos): Array<Chip<ReliabilityRow>> => [
  ...agentChips<ReliabilityRow>(agents),
  { id: 'errors', label: 'With errors', keeps: (row) => row.failed + row.stalled > 0 },
];

/** The key and the name an error kind's row goes by; kind null is the failed runs nobody classified. */
export const kindKey = (row: ReliabilityErrorKind): string => row.kind ?? 'unclassified';
export const kindName = (row: ReliabilityErrorKind): string => row.kind ?? 'Not classified';

export const errorKindColumns: Array<DataColumn<ReliabilityErrorKind>> = [
  { key: 'name', label: 'Kind', format: 'text', value: kindName },
  {
    key: 'meaning',
    label: 'What it means',
    format: 'text',
    wide: true,
    value: (row) => row.meaning,
  },
  { key: 'runs', label: 'Runs', format: 'count', value: (row) => row.runs },
  {
    key: 'agents',
    label: 'Agents',
    format: 'text',
    wrap: true,
    tip: 'The agents it hit; runs of sessions with no agent are left out',
    value: (row) => (row.agents.length === 0 ? null : row.agents.join(', ')),
  },
  {
    key: 'last',
    label: 'Last',
    format: 'when',
    tip: 'When its newest run started',
    value: (row) => Date.parse(row.lastAt),
  },
];

/** The key and the name a terminal reason's row goes by: a run with no result, or a result that named none, has its own. */
export const terminalKey = (row: ReliabilityTerminal): string =>
  row.reason ?? (row.hasResult ? 'unnamed' : 'no-result');
export const terminalName = (row: ReliabilityTerminal): string =>
  row.reason ?? (row.hasResult ? 'No reason named' : 'No result');

export const terminalColumns: Array<DataColumn<ReliabilityTerminal>> = [
  { key: 'name', label: 'Reason', format: 'text', value: terminalName },
  {
    key: 'meaning',
    label: 'What it means',
    format: 'text',
    wide: true,
    value: (row) => row.meaning,
  },
  { key: 'runs', label: 'Runs', format: 'count', value: (row) => row.runs },
  {
    key: 'share',
    label: 'Share',
    format: 'rate',
    tip: 'Over every run that ended',
    value: (row) => row.share,
  },
  {
    key: 'agents',
    label: 'Agents',
    format: 'count',
    tip: 'How many agents had a run that ended this way',
    value: (row) => row.agents,
  },
];

/** The note under the toolbar: what stopping a run part-way does to the figures below. */
export const reliabilityNote =
  'A run you stop part-way records no usage for the call it stopped, so it may count under No result in the terminal reasons.';

/** What the tab says about where its figures come from (the side panel with nothing picked). */
export const reliabilityAbout: ReadonlyArray<string> = [
  'Outcomes, error kinds and the short error text come from the hub’s run log (runs). Terminal reasons come from each run’s last usage row. Run time is from a run’s start to its end; a run still going counts in Running and not in the times.',
  'A run belongs to the range it started in, and to the account its usage rows went to; a run with none (it failed or was stopped before its first result) counts on the account its session ran on last.',
];
