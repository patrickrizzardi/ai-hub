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

/*
 * The Tools tab's tables as data (docs/mockups/usage.html, `tabToolCalls`): the test runs of each
 * project, every tool, and the Bash commands by group. Every figure is the server's
 * (shared/validation/UsageTools.ts, `UsageToolsSchema`); where the mockup's wording differed from
 * that contract's, the text here follows the contract. The one that matters is the overlap rule:
 * calls that run side by side each count their own time, so a tool's, a project's or a command's
 * times add up to more than Time in tools whenever calls overlap, and Time in tools counts the time
 * at least one call was running.
 */

/** The key and name of the row that holds the test runs of sessions in no project. */
export const NO_PROJECT_KEY = 'no-project';
export const NO_PROJECT_NAME = 'No project';

/** A project's test runs, as a row of the tests table. */
export interface TestRow extends UsageTestProject {
  readonly key: string;
  readonly name: string;
}

/** The tests table's rows, most test time first as the server lists them; a project's id keeps two projects of one name apart. */
export const testRows = (data: UsageTools): Array<TestRow> =>
  data.tests.map((project) => ({
    ...project,
    key: project.projectId === null ? NO_PROJECT_KEY : String(project.projectId),
    name: project.name ?? NO_PROJECT_NAME,
  }));

/** A project is slow when its 95th percentile test run takes longer than this many milliseconds (a minute). */
export const SLOW_TEST_MS = 60_000;

export const isSlowProject = (project: Pick<UsageTestProject, 'ms'>): boolean =>
  project.ms.p95 > SLOW_TEST_MS;

/** The name of an agent on a call or a row; a session with no agent is "No agent". */
export const agentName = (agent: { readonly name: string } | null): string =>
  agent === null ? 'No agent' : agent.name;

/** The name of a call's project; a session with no project is "No project". */
export const projectName = (project: { readonly name: string } | null): string =>
  project === null ? NO_PROJECT_NAME : project.name;

/** A call's first line in a panel: when, by which agent, in which project. */
export const callWhere = (call: UsageToolCall, when: string): string =>
  [when, agentName(call.agent), projectName(call.project)].join(' · ');

/** A tool's name as a tile writes it: the hub's own tools without their prefix. */
export const HUB_TOOL_PREFIX = 'mcp__hub__';
export const shortToolName = (name: string): string =>
  name.startsWith(HUB_TOOL_PREFIX) ? name.slice(HUB_TOOL_PREFIX.length) : name;

const callTime = 'one call, from the call to its result';

/** The tests table's columns, in the mockup's order; `chart` draws a project's test time per bucket. */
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

/** The tools table's columns, in the mockup's order. */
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

/** The Bash table's columns, in the mockup's order. */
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

/** What the tab says about where its figures come from (the side panel with nothing picked). */
export const toolsAbout: ReadonlyArray<string> = [
  'Every figure comes from the tool calls in each session’s transcript: the tool’s name, the label the hub makes from its input (for Bash the command’s first line, secrets redacted, cut to 120 characters), when it started, how long it took from the call to its result, and whether the result was an error.',
  'A call’s time includes any wait for your approval, and is cut off at the end of its run, so Time in tools never passes the runs’ wall time. A call counts in the range its run started in and on the account that run ran on. Time in tools counts the time at least one call of a run was running, so calls that run side by side count once; it is the same figure as Efficiency’s In tools. The times per tool, per project and per command are each call’s own, so they add up to more than Time in tools whenever calls overlap.',
  'What the data cannot supply: calls made inside a sub-agent’s own conversation are not in the transcript and are not counted; a call with no result yet is not stored; a call that falls in no run (from before runs were recorded, or at a run’s edge) is counted nowhere on this tab.',
];
