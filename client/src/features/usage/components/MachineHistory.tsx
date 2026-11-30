import type { ResourceHistory } from '@shared/validation/ResourceUsage';
import type { ReactElement } from 'react';
import { useId, useMemo, useState } from 'react';

import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { cx } from '@/lib/cx';

import { useProjects } from '../../library/api/queries';
import { readFailure } from '../api/queries';
import { useResourceHistory } from '../api/machineQueries';
import type { HistoryMetric, HistoryRangeName } from '../logic/machineHistory';
import {
  buildStack,
  formatChartValue,
  formatClock,
  formatDayClock,
  historyMetrics,
  historyRanges,
  hourRows,
  peakBucket,
  readoutAt,
} from '../logic/machineHistory';
import { MachineChart } from './MachineChart';
import { MachineReadout } from './MachineReadout';
import { LiveRegion } from './Notes';

/*
 * The History section of the Machine tab (the approved frame of card #1473): a project, Memory or
 * CPU, and Today, Yesterday or 7 days over one project's chart and its readout. Loading, a read that
 * failed (with Try again) and a project with nothing in the range are drawn in the chart's place.
 */

/** The key the history read and the project list give the sessions that belong to no project. */
const NO_PROJECT = 'none';

export const MachineHistory = ({
  heaviestProject,
  timeZone,
  phone,
}: {
  /**
   * The key of the heaviest project running now ("none" for sessions with no project), which the
   * history opens on; null when nothing runs, and then the first project the user has.
   */
  readonly heaviestProject: string | null;
  readonly timeZone: string;
  readonly phone: boolean;
}): ReactElement => {
  const headingId = useId();
  const projects = useProjects();
  const [chosen, setChosen] = useState<string | null>(null);
  const [metric, setMetric] = useState<HistoryMetric>('memory');
  const [range, setRange] = useState<HistoryRangeName>('today');
  const options = useMemo(
    () => [
      ...(projects.data ?? []).map((project) => ({
        value: String(project.id),
        label: project.name,
      })),
      { value: NO_PROJECT, label: 'No project' },
    ],
    [projects.data],
  );
  const known = (key: string | null): key is string =>
    key !== null && options.some((option) => option.value === key);
  const projectKey = [chosen, heaviestProject].find(known) ?? options[0]?.value ?? null;
  const projectLabel = options.find((option) => option.value === projectKey)?.label ?? '';
  const history = useResourceHistory(projects.data === undefined ? null : projectKey, range);

  const content = (): ReactElement => {
    if (projects.error !== null) {
      return (
        <p role="alert" className="m-0 px-4 py-6 text-ui text-dim">
          {readFailure(projects.error)}
        </p>
      );
    }
    if (history.error !== null) {
      return (
        <div role="alert" className="flex flex-wrap items-center gap-3 px-4 py-6 text-ui text-dim">
          <span>{readFailure(history.error)}</span>
          <button
            type="button"
            onClick={() => void history.refetch()}
            className="cursor-pointer rounded-control border-0 bg-surface-2 px-2.5 py-1.5 text-label text-fg ring-1 ring-line ring-inset hover:bg-hover"
          >
            Try again
          </button>
        </div>
      );
    }
    if (history.data === undefined) {
      return (
        <div className="grid gap-2.5 px-4 py-6">
          <div className="h-[170px] rounded-control bg-surface-3" />
          <LiveRegion role="status" className="text-small text-dim">
            Reading history…
          </LiveRegion>
        </div>
      );
    }
    return (
      <HistoryBody
        key={`${projectKey ?? ''}-${range}`}
        history={history.data}
        metric={metric}
        range={range}
        projectLabel={projectLabel}
        timeZone={timeZone}
        phone={phone}
      />
    );
  };

  return (
    <section aria-labelledby={headingId} className="border-t border-line-solid">
      <div className="flex flex-wrap items-center gap-2.5 border-b border-line px-4 py-3 max-[700px]:px-3.5">
        <h2 id={headingId} className="m-0 text-ui font-semibold">
          History
        </h2>
        <div className="w-[180px] max-[700px]:w-full">
          <Select
            look="field"
            aria-label="Project"
            options={options}
            value={projectKey ?? undefined}
            onValueChange={setChosen}
          />
        </div>
        <SegmentedControl
          aria-label="Measure"
          framed
          value={metric}
          onValueChange={setMetric}
          segments={historyMetrics.map((one) => ({ value: one.id, label: one.label }))}
        />
        <SegmentedControl
          aria-label="Range"
          framed
          className="ml-auto max-[700px]:ml-0"
          value={range}
          onValueChange={setRange}
          segments={historyRanges.map((one) => ({ value: one.id, label: one.label }))}
        />
      </div>
      {content()}
    </section>
  );
};

const HistoryBody = ({
  history,
  metric,
  range,
  projectLabel,
  timeZone,
  phone,
}: {
  readonly history: ResourceHistory;
  readonly metric: HistoryMetric;
  readonly range: HistoryRangeName;
  readonly projectLabel: string;
  readonly timeZone: string;
  readonly phone: boolean;
}): ReactElement => {
  const stack = useMemo(() => buildStack(history, metric), [history, metric]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const peak = peakBucket(stack);
  if (peak < 0) {
    return (
      <p className="m-0 px-4 py-6 text-ui text-dim">
        No samples for {projectLabel} in this range: the hub took no reading.
      </p>
    );
  }
  const shown = cursor !== null && stack.times[cursor] !== undefined ? cursor : peak;
  const shownTime = stack.times[shown] ?? stack.fromMs;
  const rangeWords = historyRanges.find((one) => one.id === range)?.label.toLowerCase() ?? '';
  const measure = metric === 'memory' ? 'memory' : 'CPU';
  const legend = [...stack.groups].reverse();
  const hours = hourRows(stack, timeZone);
  const clock = (timeMs: number): string =>
    stack.toMs - stack.fromMs > 2 * 24 * 3600 * 1000
      ? formatDayClock(timeMs, timeZone)
      : formatClock(timeMs, timeZone);
  return (
    <div className={cx('grid', phone ? 'grid-cols-1' : 'grid-cols-[minmax(0,1fr)_290px]')}>
      <div className="min-w-0 py-3.5 pr-2 pl-4 max-[700px]:px-3">
        <MachineChart
          stack={stack}
          label={`${projectLabel} ${measure} ${rangeWords}, stacked by session and service`}
          timeZone={timeZone}
          phone={phone}
          shown={shown}
          pinned={pinned}
          onMove={(index) => setCursor(index)}
          onPin={(index) => {
            setCursor(index);
            setPinned((held) => !held);
          }}
          onLeave={() => {
            if (!pinned) {
              setCursor(null);
            }
          }}
          onEscape={() => {
            setPinned(false);
            setCursor(null);
          }}
        />
        <ul className="m-0 mt-2 flex list-none flex-wrap gap-x-3.5 gap-y-1.5 p-0 pl-10 text-small text-dim max-[700px]:pl-0">
          {legend.map((group) => (
            <li key={group.key} className="inline-flex items-center gap-1.5">
              <i
                aria-hidden="true"
                className={cx('h-[9px] w-[9px] rounded-[1px]', group.look.swatch)}
              />
              {group.label}
            </li>
          ))}
          <li className="inline-flex items-center gap-1.5">
            <i
              aria-hidden="true"
              className="h-0 w-3.5 border-t-[1.5px] border-dashed border-crit"
            />
            {`Machine ${measure}, every project`}
          </li>
        </ul>
      </div>
      <div className="border-l border-line px-3 py-3.5 max-[700px]:border-t max-[700px]:border-l-0">
        <MachineReadout
          stack={stack}
          readout={readoutAt(stack, shown)}
          timeMs={shownTime}
          pinned={pinned}
          isPeak={cursor === null}
          projectName={projectLabel}
          timeZone={timeZone}
        />
        <p className="mt-2.5 mb-0 text-meta leading-normal text-dim">
          Hover or arrow along the chart to move the minute. Click pins it.
        </p>
      </div>
      <table className="sr-only">
        <caption>{`${projectLabel} ${measure} ${rangeWords}, hour by hour`}</caption>
        <thead>
          <tr>
            <th scope="col">Hour</th>
            <th scope="col">Average</th>
            <th scope="col">Highest</th>
            <th scope="col">Machine, highest</th>
          </tr>
        </thead>
        <tbody>
          {hours.map((hour) => (
            <tr key={hour.startMs}>
              <th scope="row">{clock(hour.startMs)}</th>
              <td>{hour.average === null ? '' : formatChartValue(stack, hour.average)}</td>
              <td>{hour.peak === null ? '' : formatChartValue(stack, hour.peak)}</td>
              <td>{hour.machinePeak === null ? '' : formatChartValue(stack, hour.machinePeak)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
