import type { JobStatsRow, ScheduledJobView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { FilterChip } from '@/components/ui/FilterChip';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { inBackground } from '@/lib/background';
import { useHistory } from '../api/queries';
import type { RunView } from '../logic/history';
import { queryOfView, runViewLabels, runViews, viewCount } from '../logic/history';
import { LoadFailure, LoadingSkeleton } from './LoadStates';
import { RunsTable } from './RunsTable';

const ALL_JOBS = 'all';

/**
 * History's runs (docs/mockups frame 10): a job Select and chips for status and outcome, each with
 * its count in the range, then the runs a page at a time, newest first.
 */
export const RunsSection = ({
  stats,
  jobs,
  since,
  view,
  jobFilter,
  now,
  timeZone,
  phone,
  onViewChange,
  onJobFilter,
}: {
  readonly stats: ReadonlyArray<JobStatsRow>;
  readonly jobs: ReadonlyArray<ScheduledJobView>;
  readonly since: string | null;
  readonly view: RunView;
  readonly jobFilter: number | null;
  readonly now: Date;
  readonly timeZone: string;
  readonly phone: boolean;
  readonly onViewChange: (view: RunView) => void;
  readonly onJobFilter: (jobId: number | null) => void;
}): ReactElement => {
  const asked = queryOfView(view);
  const runs = useHistory({
    jobId: jobFilter,
    since,
    status: asked.status ?? null,
    outcome: asked.outcome ?? null,
  });
  const jobOptions: ReadonlyArray<SelectOption> = [
    { value: ALL_JOBS, label: 'All jobs' },
    ...jobs.map((job) => ({ value: String(job.id), label: job.name })),
  ];
  const loaded = runs.data?.pages.flat() ?? [];
  const total = viewCount(view, stats, jobFilter);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-t border-line-solid px-4 py-3">
        <h3 className="m-0 mr-1.5 text-ui font-semibold">Runs</h3>
        <div className="w-[200px]">
          <Select
            aria-label="Job"
            options={jobOptions}
            value={jobFilter === null ? ALL_JOBS : String(jobFilter)}
            onValueChange={(value) => onJobFilter(value === ALL_JOBS ? null : Number(value))}
          />
        </div>
        <div
          role="group"
          aria-label="Filter runs"
          className="flex max-w-full gap-0.5 overflow-x-auto"
        >
          {runViews.map((one) => (
            <FilterChip
              key={one}
              framed
              pressed={view === one}
              onPressedChange={() => onViewChange(one)}
            >
              {/* the count reads in the label's colour (frame 10): FilterChip's own count is the
                  faint step, which is 3.07:1 on a chip and fails AA */}
              {runViewLabels[one]} {viewCount(one, stats, jobFilter)}
            </FilterChip>
          ))}
        </div>
      </div>
      {runs.isPending ? <LoadingSkeleton what="runs" /> : null}
      {runs.isError ? (
        <LoadFailure what="runs" error={runs.error} onRetry={() => inBackground(runs.refetch())} />
      ) : null}
      {runs.isSuccess && loaded.length === 0 ? (
        <p className="m-0 px-4 py-4 text-ui text-dim">
          No run matches.{' '}
          {jobFilter === null && view === 'all'
            ? 'Nothing ran in this range.'
            : 'Try another job or chip.'}
        </p>
      ) : null}
      {runs.isSuccess && loaded.length > 0 ? (
        <>
          <RunsTable runs={loaded} timeZone={timeZone} now={now} phone={phone} />
          <div className="flex items-center gap-2 px-4 py-2.5 text-small text-dim">
            Showing {loaded.length} of {Math.max(total, loaded.length)}
            {runs.hasNextPage ? (
              <Button
                variant="ghost"
                size="sm"
                aria-disabled={runs.isFetchingNextPage || undefined}
                onClick={() => inBackground(runs.fetchNextPage())}
              >
                Show more
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </>
  );
};
