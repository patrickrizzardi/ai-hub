import type {
  UsageBashRow,
  UsageTestProject,
  UsageToolCall,
  UsageToolRow,
  UsageTools,
} from '@shared/validation/UsageTools';
import type { ReactNode } from 'react';

import type { Chip, DataColumn } from './tableColumns';
import { figureColumns } from './tableColumns';

export const NO_PROJECT_KEY = 'no-project';
export const NO_PROJECT_NAME = 'No project';

export interface TestRow extends UsageTestProject {
  readonly key: string;
  readonly name: string;
}

export const testRows = (data: UsageTools): Array<TestRow> =>
  data.tests.map((project) => ({
    ...project,
    key: project.projectId === null ? NO_PROJECT_KEY : String(project.projectId),
    name: project.name ?? NO_PROJECT_NAME,
  }));

export const SLOW_TEST_MS = 60_000;

export const isSlowProject = (project: Pick<UsageTestProject, 'ms'>): boolean =>
  project.ms.p95 > SLOW_TEST_MS;

export const agentName = (agent: { readonly name: string } | null): string =>
  agent === null ? 'No agent' : agent.name;

export const projectName = (project: { readonly name: string } | null): string =>
  project === null ? NO_PROJECT_NAME : project.name;

export const callWhere = (call: UsageToolCall, when: string): string =>
  [when, agentName(call.agent), projectName(call.project)].join(' · ');

export const HUB_TOOL_PREFIX = 'mcp__hub__';
export const shortToolName = (name: string): string =>
  name.startsWith(HUB_TOOL_PREFIX) ? name.slice(HUB_TOOL_PREFIX.length) : name;

const callTime = 'one call, from the call to its result';

export const testColumns = (
  chart: (row: TestRow) => ReactNode,
  unit: 'hour' | 'day',
): Array<DataColumn<TestRow>> => [
  { key: 'name', label: 'Project', format: 'text', value: (row) => row.name },
  { key: 'runs', label: 'Runs', menuLabel: 'Test runs', format: 'count', value: (row) => row.runs },
  ...figureColumns<TestRow>({
    key: 'tt',
    name: 'Test time',
    spread: (row) => row.ms,
    total: (row) => row.totalMs,
    format: 'td',
    on: ['total', 'median', 'p95'],
    tip: 'one test run, from the call to its result',
  }),
  {
    key: 'max',
    label: 'Slowest',
    menuLabel: 'Slowest run',
    format: 'td',
    value: (row) => row.slowestMs,
  },
  {
    key: 'fail',
    label: 'Failed',
    menuLabel: 'Failure rate',
    format: 'rate',
    tip: 'Test runs whose command ended in an error',
    value: (row) => row.failureRate,
  },
  {
    key: 'share',
    label: 'Of call time',
    menuLabel: 'Share of the project’s call time',
    format: 'rate',
    tip: 'Test time over every call’s own time in the project’s sessions, added up. Calls that run side by side add up, so this is not a share of the time spent in tools.',
    value: (row) => row.share,
  },
  {
    key: 'perBucket',
    label: `Per ${unit}`,
    format: 'text',
    sortable: false,
    noPanel: true,
    value: (row) => row.perBucket.join(', '),
    cell: chart,
  },
];

export const testChips: ReadonlyArray<Chip<TestRow>> = [
  { id: 'all', label: 'All' },
  {
    id: 'slow',
    label: 'Slow',
    tip: 'Projects whose 95th percentile test run takes over a minute',
    keeps: isSlowProject,
  },
];

export const toolColumns: ReadonlyArray<DataColumn<UsageToolRow>> = [
  { key: 'name', label: 'Tool', format: 'text', value: (row) => row.name },
  { key: 'calls', label: 'Calls', format: 'count', value: (row) => row.calls },
  ...figureColumns<UsageToolRow>({
    key: 'time',
    name: 'Time',
    spread: (row) => row.ms,
    total: (row) => row.totalMs,
    format: 'td',
    on: ['total', 'avg', 'median', 'p95'],
    tip: callTime,
  }),
  {
    key: 'errors',
    label: 'Errors',
    menuLabel: 'Error rate',
    format: 'rate',
    tip: 'Calls whose result was an error',
    value: (row) => row.errorRate,
  },
  {
    key: 'share',
    label: 'Of call time',
    menuLabel: 'Share of all call time',
    format: 'rate',
    tip: 'Its time over every call’s own time added up. Calls that run side by side add up, so this is not a share of the time spent in tools.',
    value: (row) => row.share,
  },
];

export const toolChips: ReadonlyArray<Chip<UsageToolRow>> = [
  { id: 'all', label: 'All' },
  {
    id: 'hub',
    label: 'Hub tools',
    tip: 'The hub’s own tools: dispatching agents, the board, plans',
    keeps: (row) => row.hub,
  },
  {
    id: 'cli',
    label: 'Built-in tools',
    tip: 'The tools the Claude CLI brings: Bash, Read, Edit, Grep and the rest',
    keeps: (row) => !row.hub,
  },
];

export const bashColumns: ReadonlyArray<DataColumn<UsageBashRow>> = [
  { key: 'name', label: 'Command', format: 'text', value: (row) => row.group },
  {
    key: 'slowest',
    label: 'Slowest call',
    format: 'text',
    wide: true,
    mono: true,
    value: (row) => row.slowestLabel,
  },
  { key: 'calls', label: 'Calls', format: 'count', value: (row) => row.calls },
  ...figureColumns<UsageBashRow>({
    key: 'time',
    name: 'Time',
    spread: (row) => row.ms,
    total: (row) => row.totalMs,
    format: 'td',
    on: ['total', 'median', 'p95'],
    tip: callTime,
  }),
  {
    key: 'errors',
    label: 'Errors',
    menuLabel: 'Error rate',
    format: 'rate',
    tip: 'Commands that exited with an error',
    value: (row) => row.errorRate,
  },
];

export const toolsTips = {
  calls: 'Every tool call of the runs that started in this range',
  toolMs:
    'The time at least one tool call was running, from the call to its result and including any wait for your approval, each call cut off at the end of its run so it never passes the runs’ wall time. Calls that run side by side count once. Efficiency’s In tools is the same figure.',
  slowest: 'The tool with the highest 95th percentile among tools with at least 5 calls',
  errorRate:
    'Calls whose result was an error. For Bash that is a command that exited with an error, a grep that found nothing included.',
} as const;

export const toolsAbout: ReadonlyArray<string> = [
  'Every figure comes from the tool calls in each session’s transcript: the tool’s name, the label the hub makes from its input (for Bash the command’s first line, secrets redacted, cut to 120 characters), when it started, how long it took from the call to its result, and whether the result was an error.',
  'A call’s time includes any wait for your approval, and is cut off at the end of its run, so Time in tools never passes the runs’ wall time. A call counts in the range its run started in and on the account that run ran on. Time in tools counts the time at least one call of a run was running, so calls that run side by side count once; it is the same figure as Efficiency’s In tools. The times per tool, per project and per command are each call’s own, so they add up to more than Time in tools whenever calls overlap.',
  'What the data cannot supply: calls made inside a sub-agent’s own conversation are not in the transcript and are not counted; a call with no result yet is not stored; a call that falls in no run (from before runs were recorded, or at a run’s edge) is counted nowhere on this tab.',
];
