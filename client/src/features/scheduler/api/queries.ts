import type {
  InfiniteData,
  UseInfiniteQueryResult,
  UseMutationResult,
  UseQueryResult,
} from '@tanstack/react-query';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  JobStatsRow,
  ScheduleInput,
  ScheduledJobInput,
  ScheduledJobUpdate,
  ScheduledJobView,
  ScheduledRunDetail,
  ScheduledRunView,
  SchedulePreview,
} from '@shared/validation/Scheduler';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { applyJob, applyRun, dropJob } from './cache';
import type { HistoryFilter } from './keys';
import { schedulerKeys } from './keys';
import { useSocketKeptQuery } from '@/lib/socketGate';

/*
 * Every Scheduler read and write. Paths and shapes are docs/scheduler-api.md and
 * shared/validation/Scheduler.ts; a write answers with the full row, which is swapped into the
 * cache, and the hub's pushes (api/cache.ts) keep the rest current.
 */

/** Runs read per page of History. */
export const HISTORY_PAGE = 50;

/** The jobs, by name. */
export const useJobs = (): UseQueryResult<Array<ScheduledJobView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: schedulerKeys.jobs,
    queryFn: async () => request('GET', '/scheduled-jobs'),
  });
};

/** A job's latest runs, newest first. */
export const useJobRuns = (
  jobId: number,
  limit: number,
  enabled: boolean,
): UseQueryResult<Array<ScheduledRunView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: [...schedulerKeys.runsOf(jobId), limit],
    enabled,
    queryFn: async () => request('GET', `/scheduled-runs?jobId=${jobId}&limit=${limit}`),
  });
};

const historyPath = (filter: HistoryFilter, before: number | null): string => {
  const query = new URLSearchParams({ limit: String(HISTORY_PAGE) });
  if (filter.jobId !== null) {
    query.set('jobId', String(filter.jobId));
  }
  if (filter.status !== null) {
    query.set('status', filter.status);
  }
  if (filter.outcome !== null) {
    query.set('outcome', filter.outcome);
  }
  if (filter.since !== null) {
    query.set('since', filter.since);
  }
  if (before !== null) {
    query.set('before', String(before));
  }
  return `/scheduled-runs?${query.toString()}`;
};

/** History's runs, newest first, a page at a time: the next page starts after the last run read. */
export const useHistory = (
  filter: HistoryFilter,
): UseInfiniteQueryResult<InfiniteData<Array<ScheduledRunView>, number | null>, ApiError> => {
  const request = useRequest();
  return useInfiniteQuery({
    queryKey: schedulerKeys.historyOf(filter),
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) =>
      request<Array<ScheduledRunView>>('GET', historyPath(filter, pageParam)),
    getNextPageParam: (lastPage) =>
      lastPage.length < HISTORY_PAGE ? undefined : (lastPage.at(-1)?.id ?? undefined),
  });
};

/** The By job table: the counts of each job that has runs since `since` (null: all time). */
export const useStats = (since: string | null): UseQueryResult<Array<JobStatsRow>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: schedulerKeys.statsSince(since),
    queryFn: async () =>
      request(
        'GET',
        since === null
          ? '/scheduled-runs/stats'
          : `/scheduled-runs/stats?since=${encodeURIComponent(since)}`,
      ),
  });
};

/** The Inbox's "Scheduled job" items: `open` waits on the owner, `read` is what Done moved. */
export const useScheduledInbox = (
  state: 'open' | 'read',
): UseQueryResult<Array<ScheduledRunDetail>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: schedulerKeys.inboxOf(state),
    queryFn: async () => request('GET', `/scheduled-runs/inbox?state=${state}`),
    ...kept,
  });
};

/** Both Inbox lists together, for a page that shows them: empty until read, and whether a read failed. */
export const useScheduledLists = (): {
  readonly open: ReadonlyArray<ScheduledRunDetail>;
  readonly read: ReadonlyArray<ScheduledRunDetail>;
  readonly failed: boolean;
} => {
  const open = useScheduledInbox('open');
  const read = useScheduledInbox('read');
  return { open: open.data ?? [], read: read.data ?? [], failed: open.isError || read.isError };
};

/** One run whole, for a link that opens a run the lists do not hold. */
export const useRun = (id: number): UseQueryResult<ScheduledRunDetail, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: schedulerKeys.run(id),
    queryFn: async () => request('GET', `/scheduled-runs/${id}`),
  });
};

/**
 * The next three due times of a schedule, read by the hub with the code the sweep uses. Held back
 * while the draft is not a valid schedule (`schedule` null), and the last answer stays on screen
 * while the next one loads, so the line does not flicker as a field is typed.
 */
export const usePreview = (
  schedule: ScheduleInput | null,
  timeZone: string,
): UseQueryResult<SchedulePreview, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: schedulerKeys.preview(schedule, timeZone),
    queryFn: async () => request('POST', '/scheduled-jobs/preview', { schedule, timeZone }),
    enabled: schedule !== null,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
};

export const useCreateJob = (): UseMutationResult<
  ScheduledJobView,
  ApiError,
  ScheduledJobInput
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input) => request<ScheduledJobView>('POST', '/scheduled-jobs', input),
    onSuccess: (job) => applyJob(client, job),
  });
};

export interface JobUpdate {
  readonly id: number;
  readonly fields: ScheduledJobUpdate;
}

/** Save changes, and the on/off switch (`enabled`): both are a PATCH. */
export const useUpdateJob = (): UseMutationResult<ScheduledJobView, ApiError, JobUpdate> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, fields }) =>
      request<ScheduledJobView>('PATCH', `/scheduled-jobs/${id}`, fields),
    onSuccess: (job) => applyJob(client, job),
  });
};

/** A job's on/off change as every switch of it sees it: pending, or refused with the hub's reason. */
export interface JobEnabledChange {
  /** Ask the hub to turn the job on or off. Ignored while a change of this job is pending. */
  readonly change: (enabled: boolean) => void;
  readonly isPending: boolean;
  /** Why the latest change was refused; null after a flip that went through, or when the job has been written since. */
  readonly error: Error | null;
}

/** What the change was asked against: the job's `updatedAt` then, to tell a refusal that still holds from a stale one. */
interface AskedAgainst {
  readonly updatedAt: string;
}

/**
 * The on/off switch of a job, for the editor header and the list row alike. It is one mutation key
 * per job, so a change begun from either switch shows as pending, and a refusal as an error, in
 * both. Not optimistic: the job in the list changes only when the hub's answer is written back.
 * The latest change per job decides, so the next flip clears an earlier refusal. A refusal also
 * goes once the job has been written by anyone since (its `updatedAt` moved on: a save, a push, a
 * refetch), because the reason it gave was about a job that is no longer the one shown.
 */
export const useJobEnabled = (
  job: Pick<ScheduledJobView, 'id' | 'updatedAt'>,
): JobEnabledChange => {
  const request = useRequest();
  const client = useQueryClient();
  const mutationKey = schedulerKeys.enabledOf(job.id);
  const { mutate } = useMutation<ScheduledJobView, ApiError, boolean, AskedAgainst>({
    mutationKey,
    mutationFn: async (enabled) =>
      request<ScheduledJobView>('PATCH', `/scheduled-jobs/${job.id}`, { enabled }),
    onMutate: () => ({ updatedAt: job.updatedAt }),
    onSuccess: (written) => applyJob(client, written),
  });
  const latest = useMutationState({
    filters: { mutationKey },
    select: (mutation) => mutation.state,
  }).at(-1);
  const isPending = latest?.status === 'pending';
  const refused =
    latest?.status === 'error' &&
    (latest.context as AskedAgainst | undefined)?.updatedAt === job.updatedAt;
  return {
    change: (enabled) => {
      if (!isPending) {
        mutate(enabled);
      }
    },
    isPending,
    error: refused ? latest.error : null,
  };
};

export const useDeleteJob = (): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<undefined>('DELETE', `/scheduled-jobs/${id}`),
    onSuccess: (_none, id) => dropJob(client, id),
  });
};

/** Run now: the run the hub started. A 409 (a run is going, or no place is free) rejects with its message. */
export const useRunNow = (): UseMutationResult<ScheduledRunDetail, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<ScheduledRunDetail>('POST', `/scheduled-jobs/${id}/run-now`),
    onSuccess: (run) => applyRun(client, run),
  });
};

/** Done on an Inbox item: the run moves to Read. Nothing is sent to the agent. */
export const useMarkRead = (): UseMutationResult<ScheduledRunDetail, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<ScheduledRunDetail>('POST', `/scheduled-runs/${id}/read`),
    onSuccess: (run) => applyRun(client, run),
  });
};
