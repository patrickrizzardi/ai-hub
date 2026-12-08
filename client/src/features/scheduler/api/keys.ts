import type { ScheduledOutcome, ScheduledRunStatus } from '@shared/validation/Scheduler';

/** What a History list is read for: the job, the status or outcome chip, and where the range starts. */
export interface HistoryFilter {
  readonly jobId: number | null;
  readonly status: ScheduledRunStatus | null;
  readonly outcome: ScheduledOutcome | null;
  readonly since: string | null;
}

/** Every key the Scheduler caches under: one place, so a write and a read never disagree. */
export const schedulerKeys = {
  all: ['scheduler'] as const,
  jobs: ['scheduler', 'jobs'] as const,
  /** The one on/off change of a job: its pending and refused states are read by the list row and the header alike. */
  enabledOf: (jobId: number) => ['scheduler', 'jobs', jobId, 'enabled'] as const,
  /** Every list of runs: History's pages and a job's last runs. */
  history: ['scheduler', 'history'] as const,
  historyOf: (filter: HistoryFilter) => ['scheduler', 'history', filter] as const,
  /** A job's latest runs, under the Jobs editor. */
  runsOf: (jobId: number) => ['scheduler', 'history', 'job', jobId] as const,
  stats: ['scheduler', 'stats'] as const,
  statsSince: (since: string | null) => ['scheduler', 'stats', since] as const,
  inbox: ['scheduler', 'inbox'] as const,
  inboxOf: (state: 'open' | 'read') => ['scheduler', 'inbox', state] as const,
  run: (id: number) => ['scheduler', 'run', id] as const,
  preview: (schedule: unknown, timeZone: string) =>
    ['scheduler', 'preview', schedule, timeZone] as const,
};
