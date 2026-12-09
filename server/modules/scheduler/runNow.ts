import { Op } from 'sequelize';
import { sequelize } from '../../database/models';
import ScheduledRun from '../../database/models/ScheduledRun';
import type { ScheduledRunDetail } from '../../../shared/validation/Scheduler';
import { pausedAll } from '../sessions/allHold';
import { SchedulerError } from './errors';
import { ownedJob } from './jobs';
import type { JobGuard } from './jobs';
import { pushJob, pushRun } from './push';
import { findRunDetails } from './runViews';
import { namesOfJob } from './snapshot';
import { startRun } from './start';

/*
 * Run now, apart from jobs.ts because it starts a session (start.ts imports sessions/dispatch.ts,
 * which imports the hub ops), so a file that imports it is in a cycle with the hub ops.
 */

const RUN_NOW_PAUSED_MESSAGE =
  'Pause all is on, so nothing starts. Resume all first, then Run now.';

/*
 * Run now: a run due now, whatever the job's schedule, and also when the job is off. Refused (409)
 * while a run of the job is going or waiting, while Pause all is on (nothing starts then), and
 * when no place under the running-agents limit is free right now: the owner asked for it at this moment, so it does not queue. The schedule is
 * not moved. The session is started before the answer, which is the run as it stands.
 */
export const runNow = async (
  userId: number,
  id: number,
  guard?: JobGuard,
): Promise<ScheduledRunDetail> => {
  const now = new Date();
  const run = await sequelize.transaction(async (transaction) => {
    const job = await ownedJob(userId, id, transaction);
    await guard?.({ before: job.agentId, after: job.agentId });
    if (pausedAll(userId)) throw new SchedulerError(RUN_NOW_PAUSED_MESSAGE, 'conflict');
    const unsettled = await ScheduledRun.count({
      where: { jobId: job.id, status: 'ran', settledAt: { [Op.is]: null } },
      transaction,
    });
    if (unsettled > 0) {
      throw new SchedulerError('A run of this job is still going', 'conflict');
    }
    return ScheduledRun.create(
      {
        jobId: job.id,
        userId,
        ...(await namesOfJob(job, transaction)),
        dueAt: now,
        manual: true,
        status: 'ran',
      },
      { transaction },
    );
  });
  const result = await startRun(run.id, now);
  if (result.kind === 'waiting') {
    await ScheduledRun.destroy({ where: { id: run.id, userId } });
    throw new SchedulerError(result.reason, 'conflict');
  }
  await pushJob(userId, id);
  await pushRun(userId, run.id);
  const [detail] = await findRunDetails(userId, { ids: [run.id] });
  if (detail === undefined) throw new SchedulerError('The run could not be started', 'conflict');
  return detail;
};
