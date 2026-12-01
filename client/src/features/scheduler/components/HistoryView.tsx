import type { JobStatsRow, ScheduledJobView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { EmptyState } from '@/components/ui/EmptyState';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { linkClass } from '../../inbox/components/DetailParts';
import { browserTimeZone } from '../../usage/api/queries';
import { useJobs, useStats } from '../api/queries';
import type { HistoryRange, RunView } from '../logic/history';
import { rangeLabels, ranges, sinceOf } from '../logic/history';
import { nextRunWords } from '../logic/words';
import { ByJobTable } from './ByJobTable';
import { LoadFailure, LoadingSkeleton } from './LoadStates';
import { RunsSection } from './RunsSection';

const phoneQuery = '(max-width: 760px)';

/** The soonest next run of any job, as "The first run is Monday 1 December at 09:00 (Dependency audit)." */
const firstRunSentence = (
  jobs: ReadonlyArray<ScheduledJobView>,
  now: Date,
  timeZone: string,
): string | null => {
  const [upcoming] = jobs
    .filter((job) => job.nextRunAt !== null)
    .sort((a, b) => Date.parse(a.nextRunAt ?? '') - Date.parse(b.nextRunAt ?? ''));
  if (upcoming === undefined || upcoming.nextRunAt === null) {
    return null;
  }
  return `The first run is ${nextRunWords(upcoming.nextRunAt, now, timeZone).when} (${upcoming.name}).`;
};

/** History with nothing in it yet: names the first run, or sends the owner to make a job. */
const NoRunsYet = ({
  jobs,
  now,
  timeZone,
}: {
  readonly jobs: ReadonlyArray<ScheduledJobView>;
  readonly now: Date;
  readonly timeZone: string;
}): ReactElement =>
  jobs.length === 0 ? (
    <EmptyState
      title="No runs yet"
      description="Make a job on the Jobs tab, and its runs show here."
      action={
        <Link to="/scheduler" className={linkClass}>
          Go to Jobs
        </Link>
      }
    />
  ) : (
    <EmptyState
      title="No runs yet"
      description={`${firstRunSentence(jobs, now, timeZone) ?? 'No run is planned.'} Run now on a job starts one at once.`}
    />
  );

interface HistoryBodyProps {
  readonly stats: ReadonlyArray<JobStatsRow>;
  readonly jobs: ReadonlyArray<ScheduledJobView>;
  readonly range: HistoryRange;
  readonly since: string | null;
  readonly view: RunView;
  readonly jobFilter: number | null;
  readonly now: Date;
  readonly timeZone: string;
  readonly phone: boolean;
  readonly onRangeChange: (range: HistoryRange) => void;
  readonly onViewChange: (view: RunView) => void;
  readonly onJobFilter: (jobId: number | null) => void;
}

/** The range, the By job table and the runs under it. */
const HistoryBody = (props: HistoryBodyProps): ReactElement => {
  const { stats, jobs, range, jobFilter, phone, onRangeChange, onJobFilter } = props;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start">
      <div className="flex flex-wrap items-center gap-2.5 px-4 py-3">
        <SegmentedControl
          aria-label="Range"
          framed
          segments={ranges.map((one) => ({ value: one, label: rangeLabels[one] }))}
          value={range}
          onValueChange={onRangeChange}
        />
      </div>
      <div className="flex items-baseline gap-2.5 px-4 pb-1.5">
        <h3 className="m-0 text-ui font-semibold">By job</h3>
        <span className="text-small text-dim">
          {rangeLabels[range].toLowerCase()} · pick a job to filter the runs below
        </span>
      </div>
      {stats.length === 0 ? (
        <p className="m-0 px-4 py-3 text-ui text-dim">No job has runs in this range.</p>
      ) : (
        <ByJobTable
          rows={stats}
          jobs={jobs}
          phone={phone}
          selectedJobId={jobFilter}
          onPick={(jobId) => onJobFilter(jobFilter === jobId ? null : jobId)}
        />
      )}
      <RunsSection
        stats={stats}
        jobs={jobs}
        since={props.since}
        view={props.view}
        jobFilter={jobFilter}
        now={props.now}
        timeZone={props.timeZone}
        phone={phone}
        onViewChange={props.onViewChange}
        onJobFilter={onJobFilter}
      />
    </div>
  );
};

/**
 * The History tab (docs/mockups frames 10 and 12): the range, the By job table, then one row per
 * run with a job Select and chips for status and outcome, a page at a time.
 */
export const HistoryView = ({
  jobFilter,
  onJobFilter,
}: {
  /** The job the runs are narrowed to, or null for all. */
  readonly jobFilter: number | null;
  readonly onJobFilter: (jobId: number | null) => void;
}): ReactElement => {
  const now = new Date(useNow());
  const timeZone = browserTimeZone();
  const phone = useMediaQuery(phoneQuery);
  const [range, setRange] = useState<HistoryRange>('30');
  const [view, setView] = useState<RunView>('all');
  const since = sinceOf(range, now) ?? null;
  const jobs = useJobs();
  const stats = useStats(since);

  if (stats.isPending || jobs.isPending) {
    return <LoadingSkeleton what="History" />;
  }
  if (stats.isError || jobs.isError) {
    return (
      <LoadFailure
        what="History"
        error={stats.error ?? jobs.error}
        onRetry={() => {
          inBackground(stats.refetch());
          inBackground(jobs.refetch());
        }}
      />
    );
  }
  // the jobs' own counts are all-time, so a quiet range is not mistaken for no runs ever
  const nothingEver = jobFilter === null && jobs.data.every((job) => job.counts.runs === 0);
  if (nothingEver) {
    return (
      <div className="grid gap-3 p-4">
        <NoRunsYet jobs={jobs.data} now={now} timeZone={timeZone} />
      </div>
    );
  }
  return (
    <HistoryBody
      stats={stats.data}
      jobs={jobs.data}
      range={range}
      since={since}
      view={view}
      jobFilter={jobFilter}
      now={now}
      timeZone={timeZone}
      phone={phone}
      onRangeChange={setRange}
      onViewChange={setView}
      onJobFilter={onJobFilter}
    />
  );
};
