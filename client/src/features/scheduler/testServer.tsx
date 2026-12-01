import { nextDue } from '@shared/utils/schedule';
import type {
  JobCounts,
  JobStatsRow,
  ScheduledJobInput,
  ScheduledJobUpdate,
  ScheduledJobView,
  ScheduledRunDetail,
  ScheduleInput,
  SchedulePreview,
} from '@shared/validation/Scheduler';
import { PREVIEW_TIMES } from '@shared/validation/Scheduler';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { AppShell } from '@/app/AppShell';
import { TooltipProvider } from '@/components/ui/Tooltip';

import { SignedInAs } from '../auth/AuthGate';
import { InboxPage } from '../inbox/InboxPage';
import type { Recorded } from '../library/testServer';
import { fakeServer } from '../library/testServer';
import type { Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { SchedulerPage } from './SchedulerPage';

/*
 * A small in-memory hub for the Scheduler's flow test: the network is mocked at the HTTP boundary
 * (the injected fetch), and every request goes through the page's real request code. It answers
 * the routes of docs/scheduler-api.md as the server does (next times from the shared next-run
 * function, counts off the runs it holds) and hands everything else, the agents and projects the
 * job form reads, to the Library's test server.
 */

const owner = { id: 1, name: 'Grace Hopper', email: 'grace@example.com' };

const json = (body: unknown, status = 200): Response =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export interface SchedulerServer {
  readonly transport: Transport;
  readonly requests: Array<Recorded>;
  readonly jobs: Map<number, ScheduledJobView>;
  readonly runs: Array<ScheduledRunDetail>;
}

/** The counts of one job over the runs held. */
const countsOf = (runs: ReadonlyArray<ScheduledRunDetail>): JobCounts => {
  const count = (pick: (run: ScheduledRunDetail) => boolean): number => runs.filter(pick).length;
  return {
    runs: runs.length,
    nothingFound: count((run) => run.outcome === 'nothingFound'),
    reportedFindings: count((run) => run.outcome === 'reportedFindings'),
    madeChanges: count((run) => run.outcome === 'madeChanges'),
    unfinished: count((run) => run.outcome === 'unreported' || run.outcome === 'failed'),
    skipped: count((run) => run.status === 'skipped'),
    missed: count((run) => run.status === 'missed'),
    averageTokens: 52_000,
  };
};

/** A settled run of a job, as GET /scheduled-runs/:id answers it. */
export const settledRun = (
  id: number,
  job: Pick<ScheduledJobView, 'id' | 'name' | 'agentName' | 'projectName'>,
  when: Pick<ScheduledRunDetail, 'outcome' | 'dueAt'> & Partial<ScheduledRunDetail>,
): ScheduledRunDetail => ({
  id,
  jobId: job.id,
  jobName: job.name,
  manual: false,
  status: 'ran',
  phase: 'settled',
  startedAt: when.dueAt,
  durationMs: 252_000,
  settledAt: when.dueAt,
  sessionId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
  agentCount: 3,
  totalTokens: 84_000,
  costMicros: null,
  peakContextTokens: 90_000,
  peakContextWindow: 200_000,
  peakContextAgentName: job.agentName,
  blockedByRunId: null,
  skipReason: null,
  inboxState: when.outcome === 'nothingFound' ? null : 'open',
  assumptions: [],
  report: null,
  error: null,
  agentName: job.agentName,
  projectName: job.projectName,
  ...when,
});

/** A saved job, as GET /scheduled-jobs lists it, before it has any runs. */
export const jobRow = (
  id: number,
  name: string,
  schedule: ScheduleInput,
  over: Partial<ScheduledJobView> = {},
): ScheduledJobView => ({
  id,
  name,
  agentId: 1,
  agentName: 'executor',
  projectId: 1,
  projectName: 'ai-hub',
  brief: 'Look for outdated packages.',
  enabled: true,
  schedule,
  timeZone: 'UTC',
  nextRunAt: null,
  finished: false,
  running: false,
  runningSessionId: null,
  warning: null,
  counts: countsOf([]),
  createdAt: '2025-11-01T09:00:00.000Z',
  updatedAt: '2025-11-01T09:00:00.000Z',
  ...over,
});

export const fakeSchedulerServer = (
  initialJobs: ReadonlyArray<ScheduledJobView>,
  initialRuns: ReadonlyArray<ScheduledRunDetail>,
): SchedulerServer => {
  const library = fakeServer();
  const jobs = new Map(initialJobs.map((job) => [job.id, job]));
  const runs = [...initialRuns];
  const requests: Array<Recorded> = [];

  /** The job with its counts and next run read off the runs and the clock, as the hub gives it. */
  const view = (job: ScheduledJobView): ScheduledJobView => {
    const next = nextDue(job.schedule, job.timeZone, new Date());
    return {
      ...job,
      counts: countsOf(runs.filter((run) => run.jobId === job.id)),
      nextRunAt: job.enabled && next !== null ? next.toISOString() : null,
    };
  };
  const save = (job: ScheduledJobView): ScheduledJobView => {
    const saved = { ...job, updatedAt: new Date().toISOString() };
    jobs.set(saved.id, saved);
    return view(saved);
  };

  const named = (agentId: number, projectId: number | null): Partial<ScheduledJobView> => {
    const agent = library.library.agents.find((one) => one.id === agentId);
    const project = library.library.projects.find((one) => one.id === projectId);
    return {
      agentName: agent?.name ?? 'unknown',
      projectName: project?.name ?? null,
    };
  };

  const create = (body: ScheduledJobInput): Response => {
    const id = Math.max(0, ...jobs.keys()) + 1;
    const made = jobRow(id, body.name, body.schedule, {
      agentId: body.agentId,
      projectId: body.projectId,
      brief: body.brief,
      timeZone: body.timeZone,
      enabled: body.enabled,
      ...named(body.agentId, body.projectId),
    });
    return json(save(made), 201);
  };

  const update = (id: number, body: ScheduledJobUpdate): Response => {
    const held = jobs.get(id);
    if (held === undefined) {
      return json({ error: 'Scheduled job not found' }, 404);
    }
    const changed = { ...held, ...body } as ScheduledJobView;
    return json(save({ ...changed, ...named(changed.agentId, changed.projectId) }));
  };

  const runNow = (id: number): Response => {
    const held = jobs.get(id);
    if (held === undefined) {
      return json({ error: 'Scheduled job not found' }, 404);
    }
    const started = settledRun(Math.max(0, ...runs.map((run) => run.id)) + 1, held, {
      dueAt: new Date().toISOString(),
      manual: true,
      phase: 'running',
      settledAt: null,
      durationMs: null,
      outcome: null,
      inboxState: null,
    });
    runs.push(started);
    save({ ...held, running: true, runningSessionId: started.sessionId });
    return json(started, 201);
  };

  const markRead = (id: number): Response => {
    const index = runs.findIndex((run) => run.id === id);
    const held = runs[index];
    if (held === undefined) {
      return json({ error: 'Scheduled run not found' }, 404);
    }
    const read = { ...held, inboxState: 'read' } as const;
    runs[index] = read;
    return json(read);
  };

  const stats = (): Array<JobStatsRow> =>
    [...jobs.values()]
      .map((job) => ({
        jobId: job.id,
        jobName: job.name,
        counts: countsOf(runs.filter((run) => run.jobId === job.id)),
      }))
      .filter((row) => row.counts.runs > 0);

  const listRuns = (query: URLSearchParams): Array<ScheduledRunDetail> =>
    runs
      .filter((run) => query.get('jobId') === null || run.jobId === Number(query.get('jobId')))
      .filter((run) => query.get('outcome') === null || run.outcome === query.get('outcome'))
      .filter((run) => query.get('status') === null || run.status === query.get('status'))
      .sort((a, b) => b.id - a.id);

  /** The next three due times of a schedule from now, from the shared next-run function. */
  const preview = ({
    schedule,
    timeZone,
  }: {
    schedule: ScheduleInput;
    timeZone: string;
  }): SchedulePreview => {
    const times: Array<string> = [];
    let after = new Date();
    for (let index = 0; index < PREVIEW_TIMES; index += 1) {
      const next = nextDue(schedule, timeZone, after);
      if (next === null) {
        break;
      }
      times.push(next.toISOString());
      after = next;
    }
    return { nextRunAt: times };
  };

  /** The jobs' routes: list, create, preview, save and Run now. */
  const jobRoute = (path: string, method: string, body: unknown): Response | undefined => {
    const job = /^\/scheduled-jobs\/(\d+)$/.exec(path);
    const jobRun = /^\/scheduled-jobs\/(\d+)\/run-now$/.exec(path);
    if (path === '/scheduled-jobs' && method === 'GET') {
      return json([...jobs.values()].map(view).sort((a, b) => a.name.localeCompare(b.name)));
    }
    if (path === '/scheduled-jobs' && method === 'POST') {
      return create(body as ScheduledJobInput);
    }
    if (path === '/scheduled-jobs/preview') {
      return json(preview(body as { schedule: ScheduleInput; timeZone: string }));
    }
    if (job?.[1] !== undefined && method === 'PATCH') {
      return update(Number(job[1]), body as ScheduledJobUpdate);
    }
    if (jobRun?.[1] !== undefined && method === 'POST') {
      return runNow(Number(jobRun[1]));
    }
    return undefined;
  };

  /** History's and the Inbox's routes. */
  const runRoute = (url: URL, method: string): Response | undefined => {
    const read = /^\/scheduled-runs\/(\d+)\/read$/.exec(url.pathname);
    if (url.pathname === '/scheduled-runs/stats') {
      return json(stats());
    }
    if (url.pathname === '/scheduled-runs/inbox') {
      return json(runs.filter((run) => run.inboxState === url.searchParams.get('state')));
    }
    if (read?.[1] !== undefined && method === 'POST') {
      return markRead(Number(read[1]));
    }
    return url.pathname === '/scheduled-runs' ? json(listRuns(url.searchParams)) : undefined;
  };

  const answer = (input: string, init?: RequestInit): Response | undefined => {
    const url = new URL(input, 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, path: `${path}${url.search}`, body });
    url.pathname = path;
    return jobRoute(path, method, body) ?? runRoute(url, method);
  };

  return {
    transport: {
      openSocket: null,
      fetch: async (input, init) => {
        // like a real network, the answer arrives on a later tick, never during the call
        await Promise.resolve();
        return answer(input, init) ?? library.transport.fetch(input, init);
      },
    },
    requests,
    jobs,
    runs,
  };
};

/** The Scheduler at `entry` inside the app shell, with the Inbox beside it, wired to `transport`. */
export const SchedulerHarness = ({
  transport,
  entry = '/scheduler',
}: {
  readonly transport: Transport;
  readonly entry?: string;
}): ReactElement => {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TransportProvider transport={transport}>
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route
                element={
                  <SignedInAs user={owner}>
                    <AppShell />
                  </SignedInAs>
                }
              >
                <Route path="/scheduler" element={<SchedulerPage />} />
                <Route path="/inbox" element={<InboxPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
