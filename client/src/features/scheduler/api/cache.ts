import type { QueryClient } from '@tanstack/react-query';
import type { ScheduledJobView, ScheduledRunDetail } from '@shared/validation/Scheduler';

import { inBackground } from '@/lib/background';
import { compareNames } from '@/lib/sort';

import { schedulerKeys } from './keys';

/*
 * What the Scheduler keeps in the query cache, and how a row the hub pushed (rowUpdated kinds
 * scheduledJob and scheduledRun) lands in it. A job goes into the jobs list by id; a run moves
 * between the Inbox's open and read lists by its `inboxState`, and every list of runs and the
 * per-job counts are read again, since where a run sits in them (and what the counts say) is the
 * hub's to work out. The hub's latest answer always replaces what is held.
 */

/** A list with `row` in place of the row with its id, or added when it is new. */
const upsert = <Row extends { id: number }>(
  list: ReadonlyArray<Row> | undefined,
  row: Row,
): Array<Row> | undefined => {
  if (list === undefined) {
    return undefined;
  }
  return list.some((one) => one.id === row.id)
    ? list.map((one) => (one.id === row.id ? row : one))
    : [...list, row];
};

const byNameThenId = (a: ScheduledJobView, b: ScheduledJobView): number =>
  compareNames(a.name, b.name) || a.id - b.id;

/** A job the hub wrote (a save's answer, a push): into the jobs list. */
export const applyJob = (client: QueryClient, job: ScheduledJobView): void => {
  client.setQueryData<Array<ScheduledJobView>>(schedulerKeys.jobs, (list) =>
    upsert(list, job)?.sort(byNameThenId),
  );
};

/** A job the owner deleted: out of the list, with its History. */
export const dropJob = (client: QueryClient, jobId: number): void => {
  client.setQueryData<Array<ScheduledJobView>>(schedulerKeys.jobs, (list) =>
    list?.filter((one) => one.id !== jobId),
  );
  inBackground(client.invalidateQueries({ queryKey: schedulerKeys.history }));
  inBackground(client.invalidateQueries({ queryKey: schedulerKeys.stats }));
  inBackground(client.invalidateQueries({ queryKey: schedulerKeys.inbox }));
};

const newestFirst = (a: ScheduledRunDetail, b: ScheduledRunDetail): number =>
  Date.parse(b.dueAt) - Date.parse(a.dueAt) || b.id - a.id;

/** A run the hub wrote: into the Inbox list its `inboxState` names, and out of the other. */
export const applyRun = (client: QueryClient, run: ScheduledRunDetail): void => {
  client.setQueryData(schedulerKeys.run(run.id), run);
  for (const state of ['open', 'read'] as const) {
    client.setQueryData<Array<ScheduledRunDetail>>(schedulerKeys.inboxOf(state), (list) => {
      if (list === undefined) {
        return undefined;
      }
      const others = list.filter((one) => one.id !== run.id);
      return run.inboxState === state ? [...others, run].sort(newestFirst) : others;
    });
  }
  inBackground(client.invalidateQueries({ queryKey: schedulerKeys.history }));
  inBackground(client.invalidateQueries({ queryKey: schedulerKeys.stats }));
  inBackground(client.invalidateQueries({ queryKey: schedulerKeys.jobs }));
};

/** Every Scheduler read again: the socket opened, so a push may have been missed. */
export const refreshScheduler = (client: QueryClient): void => {
  inBackground(client.invalidateQueries({ queryKey: schedulerKeys.all }));
};
