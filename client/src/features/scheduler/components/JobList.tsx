import type { ScheduledJobView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';
import { useId, useState } from 'react';

import { SearchBox } from '@/components/ui/SearchBox';
import { Spinner } from '@/components/ui/Spinner';
import { SwitchTrack } from '@/components/ui/Switch';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';
import { useDebounced } from '@/lib/useDebounced';

import { useJobEnabled } from '../api/queries';
import { nextShortWords, onceWords, scheduleWords, shortMoment } from '../logic/words';

const rowMeta = (job: ScheduledJobView): string =>
  [
    job.enabled ? null : 'Off',
    scheduleWords(job.schedule, job.timeZone),
    job.agentName,
    job.projectName ?? 'no project',
  ]
    .filter((part) => part !== null)
    .join(' · ');

/** A row's last line: a skipped run's warning, the run going now, the next run, or a finished once job. */
const RowStatus = ({
  job,
  now,
  switching,
  refusal,
}: {
  readonly job: ScheduledJobView;
  readonly now: Date;
  /** The change in flight once it has taken a second: the line says so, with a spinner. */
  readonly switching: boolean;
  /** Why the latest on/off change was refused. */
  readonly refusal: string | null;
}): ReactElement | null => {
  const line = 'font-sans text-small leading-[1.25]';
  if (refusal !== null) {
    return (
      <span title={refusal} aria-hidden="true" className={cx(line, 'line-clamp-2 text-crit')}>
        ✕ Not changed: {refusal}
      </span>
    );
  }
  if (switching) {
    return (
      <span className={cx(line, 'flex items-center gap-1.5 text-dim')}>
        <Spinner size={12} label={job.enabled ? 'Turning off' : 'Turning on'} />
        {job.enabled ? 'Turning off…' : 'Turning on…'}
      </span>
    );
  }
  if (job.warning !== null) {
    return (
      <span className={cx(line, 'text-warn')}>
        <span aria-hidden="true">⚠ </span>Skipped {shortMoment(job.warning.dueAt, job.timeZone)}:{' '}
        {job.warning.reason ?? 'the last run was still going'}
      </span>
    );
  }
  if (job.running) {
    return (
      <span className={cx(line, 'text-prose')}>
        <span aria-hidden="true" className="mr-[5px] inline-block size-[7px] rounded-round bg-ok" />
        Running now
      </span>
    );
  }
  if (job.finished && job.schedule.kind === 'once') {
    return (
      <span className={cx(line, 'text-dim')}>Ran {onceWords(job.schedule.at, job.timeZone)}</span>
    );
  }
  if (job.nextRunAt === null) {
    return null;
  }
  return (
    <span className={cx(line, 'text-dim')}>
      Next: {nextShortWords(job.nextRunAt, now, job.timeZone)}
    </span>
  );
};

/**
 * One job: a row button that opens it and a switch that flips it, side by side and never one inside
 * the other. The switch is not optimistic: the row changes when the hub's answer is written back,
 * and the editor header's switch shares this job's pending and refused state.
 */
const JobRow = ({
  job,
  selected,
  now,
  onSelect,
}: {
  readonly job: ScheduledJobView;
  readonly selected: boolean;
  readonly now: Date;
  readonly onSelect: (id: number) => void;
}): ReactElement => {
  const nameId = useId();
  const metaId = useId();
  const statusId = useId();
  const enabled = useJobEnabled(job);
  const switching = useDebounced(enabled.isPending, 1000) && enabled.isPending;
  const refusal = enabled.error === null ? null : describeFailure(enabled.error).message;
  const turnTo = job.enabled ? 'Turn off' : 'Turn on';
  const tip = enabled.isPending ? 'Saving…' : turnTo;
  return (
    <li className="group/job relative mx-2">
      <button
        type="button"
        aria-labelledby={nameId}
        aria-describedby={`${metaId} ${statusId}`}
        {...(selected ? { 'aria-current': 'true' } : {})}
        onClick={() => onSelect(job.id)}
        className={cx(
          'grid w-full cursor-pointer grid-cols-[minmax(0,1fr)] gap-[5px] rounded-control border-0 bg-transparent py-[9px] pr-[52px] pl-2.5 text-left text-fg outline-none max-[760px]:min-h-16 max-[760px]:content-center max-[760px]:pr-14',
          selected
            ? 'rounded-l-none bg-hover shadow-[inset_2px_0_0_var(--color-acc)] focus-visible:shadow-[inset_2px_0_0_var(--color-acc),inset_0_0_0_1px_var(--color-acc)]'
            : 'group-hover/job:bg-surface-2 group-has-[[role=switch]:hover]/job:bg-transparent focus-visible:shadow-[inset_0_0_0_1px_var(--color-acc)]',
        )}
      >
        <span id={nameId} className="truncate text-body leading-[1.2] font-medium">
          {job.name}
        </span>
        <span id={metaId} className="truncate text-small leading-[1.25] text-dim">
          {rowMeta(job)}
        </span>
        <span id={statusId} className="contents">
          <RowStatus job={job} now={now} switching={switching} refusal={refusal} />
        </span>
      </button>
      {refusal === null || selected ? null : (
        // The open job's header carries the same refusal as its own alert; one alert, not two.
        <p role="alert" className="sr-only">
          Not changed: {refusal}
        </p>
      )}
      <Tooltip content={tip} side="left">
        <button
          type="button"
          role="switch"
          aria-checked={job.enabled}
          aria-label={job.name}
          aria-disabled={enabled.isPending || undefined}
          onClick={() => enabled.change(!job.enabled)}
          className="group/switch absolute top-1/2 right-2 grid size-8 -translate-y-1/2 cursor-pointer place-items-center rounded-control border-0 bg-transparent p-0 outline-none hover:ring-1 hover:ring-line-strong hover:ring-inset focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc focus-visible:outline-solid aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:ring-0 max-[760px]:right-1 max-[760px]:size-11"
        >
          <SwitchTrack checked={job.enabled} />
        </button>
      </Tooltip>
    </li>
  );
};

/** The jobs, with a search box above them; picking one opens its settings, and its switch flips it. */
export const JobList = ({
  jobs,
  selectedId,
  now,
  onSelect,
}: {
  readonly jobs: ReadonlyArray<ScheduledJobView>;
  readonly selectedId: number | null;
  readonly now: Date;
  readonly onSelect: (id: number) => void;
}): ReactElement => {
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const shown = jobs.filter(
    (job) =>
      needle === '' ||
      `${job.name} ${job.agentName} ${job.projectName ?? ''}`.toLowerCase().includes(needle),
  );
  return (
    <>
      <div className="flex-none px-3.5 py-2.5">
        <SearchBox
          aria-label="Search jobs"
          placeholder="Search jobs"
          value={search}
          onValueChange={setSearch}
        />
      </div>
      {shown.length === 0 ? (
        <p className="m-0 px-4 py-5 text-ui text-dim">No job matches “{search}”.</p>
      ) : (
        <ul
          aria-label="Jobs"
          className="m-0 grid min-h-0 flex-1 list-none content-start gap-px overflow-auto p-0 pb-2"
        >
          {shown.map((job) => (
            <JobRow
              key={job.id}
              job={job}
              selected={job.id === selectedId}
              now={now}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </>
  );
};
