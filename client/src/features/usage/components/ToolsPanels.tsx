import type {
  UsageBashRow,
  UsageToolCall,
  UsageToolRow,
  UsageTools,
} from '@shared/validation/UsageTools';
import type { ReactElement } from 'react';

import { bucketAxis, bucketTitle } from '../logic/buckets';
import { formatCount, formatTd, runTime } from '../logic/format';
import { placeWhere } from '../logic/places';
import type { TestRow } from '../logic/tools';
import { agentName, callWhere } from '../logic/tools';
import { BarChart } from './BarChart';
import type { Line } from './TabSide';
import { Hint, Lines, Section } from './TabSide';

/*
 * What a row of the Tools tab holds beneath its figures in the right-hand column
 * (docs/mockups/usage.html, `tabToolCalls`' `extra`): a project's test commands, slowest runs and
 * test time per bucket, a tool's slowest calls and its time per agent, a command group's newest
 * calls. The lists are the server's, already cut to the few it keeps.
 */

interface Clocked {
  readonly timeZone: string;
  readonly now: number;
}

const plural = (count: number, one: string, many: string): string =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

/** A call as a line of a panel: when, by whom and in which project, how long, and its label whole. */
const callLine = (call: UsageToolCall, index: number, { timeZone, now }: Clocked): Line => ({
  key: `${call.at}-${index}`,
  name: callWhere(call, runTime(call.at, timeZone, now)),
  figure: formatTd(call.ms),
  ...(call.isError ? { flag: 'error' } : {}),
  code: call.label,
});

/** A project's test commands (slowest median first), its slowest test runs (newest first) and its test time per bucket. */
export const TestExtras = ({
  row,
  data,
  timeZone,
  now,
}: Clocked & {
  readonly row: TestRow;
  readonly data: UsageTools;
}): ReactElement => {
  const bucketNames = data.buckets.map((bucket) => bucketTitle(data.size, bucket.from, timeZone));
  return (
    <>
      <Section title="Its test commands, slowest median first">
        <Lines
          lines={row.commands.map((command) => ({
            key: command.key,
            name: command.key,
            mono: true,
            more: `${plural(command.runs, 'run', 'runs')} · median ${formatTd(command.medianMs)} · slowest ${formatTd(command.slowestMs)}`,
          }))}
        />
      </Section>
      <Section title="Its slowest runs, newest first">
        <Lines
          lines={row.slowest.map((run, index) => ({
            key: `${run.at}-${index}`,
            name: placeWhere(run.place),
            figure: formatTd(run.ms),
            ...(run.isError ? { flag: 'failed' } : {}),
            more: `${runTime(run.at, timeZone, now)} · ${agentName(run.agent)}`,
            code: run.label,
          }))}
        />
      </Section>
      <Section title={`Test time per ${data.size}`}>
        <BarChart
          label={`Test time per ${data.size}`}
          focusable={false}
          format={(value) => (value > 0 ? formatTd(value) : '0')}
          columns={data.buckets.map((bucket, index) => ({
            key: bucket.from,
            axis: bucketAxis(data.size, bucket.from, timeZone),
            tip: `${bucketNames[index] ?? ''}: ${formatTd(row.perBucket[index] ?? 0)}`,
            parts: [{ key: 'test', colour: 'bg-acc', value: row.perBucket[index] ?? 0 }],
          }))}
        />
      </Section>
    </>
  );
};

/** A tool's slowest calls and its calls and time per agent. */
export const ToolExtras = ({
  row,
  timeZone,
  now,
}: Clocked & { readonly row: UsageToolRow }): ReactElement => (
  <>
    <Section title="Its slowest calls">
      <Lines lines={row.slowest.map((call, index) => callLine(call, index, { timeZone, now }))} />
    </Section>
    <Section title="Per agent">
      <Lines
        lines={row.perAgent.map((one) => ({
          key: String(one.agent?.id ?? 'none'),
          name: agentName(one.agent),
          figure: formatTd(one.totalMs),
          more: plural(one.calls, 'call', 'calls'),
        }))}
      />
    </Section>
  </>
);

/** A command group's newest calls, the latest 40 the server keeps. */
export const BashExtras = ({
  row,
  timeZone,
  now,
}: Clocked & { readonly row: UsageBashRow }): ReactElement => (
  <Section
    title={`Its calls, newest first${
      row.calls > row.latest.length
        ? `, the latest ${row.latest.length} of ${formatCount(row.calls)}`
        : ''
    }`}
  >
    {row.latest.length === 0 ? (
      <Hint>No call is listed for it.</Hint>
    ) : (
      <Lines lines={row.latest.map((call, index) => callLine(call, index, { timeZone, now }))} />
    )}
  </Section>
);
