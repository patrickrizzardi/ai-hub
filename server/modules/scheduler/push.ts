import ScheduledJob from '../../database/models/ScheduledJob';
import { hasListener, publishRowUpdated } from '../library/rowUpdated';
import { viewsOfJobs } from './jobViews';
import { findRunDetails } from './runViews';

/*
 * Tells the owner's open clients a job or a run changed after the response that changed it
 * (rowUpdated kinds scheduledJob, scheduledJobRemoved and scheduledRun). Never throws: the change is stored already, and
 * a client that misses the push reloads over GET.
 */

// A run whose job is deleted (jobId null) has no job row to push.
export const pushJob = async (userId: number, jobId: number | null): Promise<void> => {
  if (jobId === null) return;
  try {
    if (!hasListener(userId)) return;
    const job = await ScheduledJob.findOne({ where: { id: jobId, userId } });
    if (job === null) return;
    const [row] = await viewsOfJobs(userId, [job]);
    if (row !== undefined) {
      publishRowUpdated(userId, { type: 'rowUpdated', kind: 'scheduledJob', row });
    }
  } catch (error) {
    console.error(`Pushing scheduled job ${jobId} failed`, error);
  }
};

export const pushJobRemoved = (userId: number, jobId: number): void => {
  try {
    publishRowUpdated(userId, {
      type: 'rowUpdated',
      kind: 'scheduledJobRemoved',
      row: { id: jobId },
    });
  } catch (error) {
    console.error(`Pushing scheduled job ${jobId} removal failed`, error);
  }
};

export const pushRun = async (userId: number, runId: number): Promise<void> => {
  try {
    if (!hasListener(userId)) return;
    const [row] = await findRunDetails(userId, { ids: [runId] });
    if (row !== undefined) {
      publishRowUpdated(userId, { type: 'rowUpdated', kind: 'scheduledRun', row });
    }
  } catch (error) {
    console.error(`Pushing scheduled run ${runId} failed`, error);
  }
};
