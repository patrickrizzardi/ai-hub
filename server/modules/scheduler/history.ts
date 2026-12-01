import { Op } from 'sequelize';
import ScheduledRun from '../../database/models/ScheduledRun';
import { HISTORY_DEFAULT_LIMIT } from '../../../shared/validation/Scheduler';
import type {
  HistoryQuery,
  JobStatsRow,
  ScheduledRunDetail,
  ScheduledRunView,
} from '../../../shared/validation/Scheduler';
import { SchedulerError, noSuchRun } from './errors';
import { pushRun } from './push';
import { findJobStats, findRunDetails, findRunViews } from './runViews';

/*
 * What the owner reads of the runs: History (rows newest first, with a keyset page by `before`),
 * the By job table, and the Inbox's "Scheduled job" items. An Inbox item is a settled run whose
 * inboxState is 'open'; Done marks it 'read', which tells nobody and sends the agent nothing.
 */

export const findHistory = async (
  userId: number,
  query: HistoryQuery,
): Promise<Array<ScheduledRunView>> =>
  findRunViews(userId, {
    ...(query.jobId === undefined ? {} : { jobId: query.jobId }),
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(query.outcome === undefined ? {} : { outcome: query.outcome }),
    ...(query.since === undefined ? {} : { since: query.since }),
    ...(query.before === undefined ? {} : { before: query.before }),
    limit: query.limit ?? HISTORY_DEFAULT_LIMIT,
  });

export const findStats = async (
  userId: number,
  since: string | undefined,
): Promise<Array<JobStatsRow>> => findJobStats(userId, since);

export const findRun = async (userId: number, id: number): Promise<ScheduledRunDetail> => {
  const [run] = await findRunDetails(userId, { ids: [id] });
  if (run === undefined) throw noSuchRun();
  return run;
};

// The Inbox's items: runs waiting on the owner, the ones marked read, or both.
export const findInboxItems = async (
  userId: number,
  state: 'open' | 'read' | 'all',
): Promise<Array<ScheduledRunDetail>> =>
  findRunDetails(userId, { inboxStates: state === 'all' ? ['open', 'read'] : [state] });

// Marks an Inbox item read. A second call changes nothing; a run that never reached the Inbox is a conflict.
export const markRunRead = async (userId: number, id: number): Promise<ScheduledRunDetail> => {
  const run = await findRun(userId, id);
  if (run.inboxState === null) {
    throw new SchedulerError('This run is not in the Inbox', 'conflict');
  }
  const [changed] = await ScheduledRun.update(
    { inboxState: 'read' },
    { where: { id, userId, inboxState: { [Op.eq]: 'open' } } },
  );
  if (changed > 0) await pushRun(userId, id);
  return findRun(userId, id);
};
