import { Op } from 'sequelize';
import ScheduledRun from '../../database/models/ScheduledRun';
import { pushJob, pushRun } from './push';

/*
 * Ends a run that never got to report: its session could not be started, or the hub lost it. The
 * run settles as `failed` with a reason safe to show, and reaches the Inbox like any run that did
 * not report nothing found. Only a run that has not settled changes, so a second call is harmless.
 */
export const failRun = async (
  run: { id: number; userId: number; jobId: number | null },
  now: Date,
  reason: string,
): Promise<void> => {
  const [changed] = await ScheduledRun.update(
    {
      settledAt: now,
      outcome: 'failed',
      error: reason,
      inboxState: 'open',
    },
    { where: { id: run.id, userId: run.userId, settledAt: { [Op.is]: null } } },
  );
  if (changed === 0) return;
  await pushRun(run.userId, run.id);
  await pushJob(run.userId, run.jobId);
};
