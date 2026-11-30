import type { ReactElement } from 'react';
import { useSearchParams } from 'react-router';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';

import { useJobs } from './api/queries';
import { HistoryView } from './components/HistoryView';
import type { JobSelection } from './components/JobsView';
import { JobsView } from './components/JobsView';

type SchedulerTab = 'jobs' | 'history';

const tabOf = (value: string | null): SchedulerTab => (value === 'history' ? 'history' : 'jobs');

const jobOf = (value: string | null): number | null => {
  const id = Number(value);
  return value !== null && Number.isInteger(id) && id > 0 ? id : null;
};

/**
 * The Scheduler (docs/mockups frames 8 to 12, card #451): jobs that start an agent on a schedule,
 * and History, which shows what each run cost across its whole agent tree. Two tabs, Jobs and
 * History. Where the owner is lives in the address (?tab=history&job=3), so a link or a reload
 * opens the same view: on Jobs `job` is the open job (`new` for a job being made), on History the
 * job the runs are narrowed to.
 */
export const SchedulerPage = (): ReactElement => {
  const [params, setParams] = useSearchParams();
  const jobs = useJobs();
  const tab = tabOf(params.get('tab'));
  const jobParam = params.get('job');

  const go = (next: { readonly tab: SchedulerTab; readonly job: string | null }): void => {
    const query = new URLSearchParams();
    if (next.tab === 'history') {
      query.set('tab', 'history');
    }
    if (next.job !== null) {
      query.set('job', next.job);
    }
    setParams(query);
  };

  const selection: JobSelection = jobParam === 'new' ? 'new' : jobOf(jobParam);

  return (
    <div className="flex h-full min-h-0 flex-col bg-region">
      <header className="flex flex-none items-center gap-3 bg-rail px-4 pt-3.5">
        <h1 className="m-0 text-title font-semibold tracking-[-0.015em]">Scheduler</h1>
        <Button
          size="sm"
          className="ml-auto max-[760px]:min-h-10"
          onClick={() => go({ tab: 'jobs', job: 'new' })}
        >
          <Icon name="plus" size={13} />
          New job
        </Button>
      </header>
      <Tabs
        value={tab}
        onValueChange={(next) => go({ tab: tabOf(next), job: null })}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList aria-label="Scheduler" className="bg-rail pt-2 max-[760px]:px-1.5">
          <TabsTrigger
            value="jobs"
            className="max-[760px]:flex-1 max-[760px]:justify-center max-[760px]:py-[13px]"
            {...(jobs.data === undefined ? {} : { count: jobs.data.length })}
          >
            Jobs
          </TabsTrigger>
          <TabsTrigger
            value="history"
            className="max-[760px]:flex-1 max-[760px]:justify-center max-[760px]:py-[13px]"
          >
            History
          </TabsTrigger>
        </TabsList>
        <TabsContent value="jobs" className="min-h-0 flex-1 data-[state=inactive]:hidden">
          <JobsView
            selection={selection}
            onSelect={(next) => go({ tab: 'jobs', job: next === null ? null : String(next) })}
          />
        </TabsContent>
        <TabsContent
          value="history"
          className="min-h-0 flex-1 overflow-auto data-[state=inactive]:hidden"
        >
          <HistoryView
            jobFilter={jobOf(jobParam)}
            onJobFilter={(jobId) =>
              go({ tab: 'history', job: jobId === null ? null : String(jobId) })
            }
          />
        </TabsContent>
      </Tabs>
    </div>
  );
};
