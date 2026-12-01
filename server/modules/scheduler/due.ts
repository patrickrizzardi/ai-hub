import { Op } from 'sequelize';
import { sequelize } from '../../database/models';
import ScheduledJob from '../../database/models/ScheduledJob';
import ScheduledRun from '../../database/models/ScheduledRun';
import type { ScheduledRunCreationAttributes } from '../../database/models/ScheduledRun';
import { nextDue } from '../../../shared/utils/schedule';
import { pausedAll } from '../sessions/allHold';
import { pushJob, pushRun } from './push';
import { namesOfJob } from './snapshot';

/*
 * The due jobs, acted on once each time they come due. A job is due when it is on and its
 * nextRunAt has come; the state is in the row, so a restart loses nothing. For a due job, in one
 * transaction with the job's row locked (so two sweeps, or Run now beside a sweep, never both act):
 *  - more than MISSED_AFTER_MS late (the hub was down): one `missed` run, never a late start. One
 *    row however many due times the gap held; the job goes on from the next one after now;
 *  - the owner's Pause all is on (sessions/allHold.ts): one `skipped` run whose reason says so, and
 *    nothing starts; a run already waiting for a place is held by start.ts, not skipped;
 *  - the job's previous run has not settled (running, or waiting for a place): a `skipped` run that
 *    names it, and the job goes on from its next due time;
 *  - otherwise a `ran` run that waits for start.ts to give it a place.
 * Either way nextRunAt moves to the next due time after now, and a once job turns itself off.
 */

export const MISSED_AFTER_MS = 90_000;

// Kept in the skipped run's `error` column and shown as its reason.
export const PAUSED_SKIP_REASON = 'Pause all was on';

interface Fired {
  userId: number;
  jobId: number;
  runId: number;
}

// Acts on one job if it is still due. Returns what it wrote, or null when it was not due any more.
const fireJob = async (jobId: number, now: Date): Promise<Fired | null> =>
  sequelize.transaction(async (transaction) => {
    const job = await ScheduledJob.findOne({
      where: { id: jobId, enabled: true, nextRunAt: { [Op.lte]: now } },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (job === null || job.nextRunAt === null) return null;
    const dueAt = job.nextRunAt;
    const base = {
      jobId: job.id,
      userId: job.userId,
      dueAt,
      ...(await namesOfJob(job, transaction)),
    };
    const unsettled = await ScheduledRun.findOne({
      where: { jobId: job.id, status: 'ran', settledAt: { [Op.is]: null } },
      order: [['id', 'DESC']],
      transaction,
    });
    const late = now.getTime() - dueAt.getTime() > MISSED_AFTER_MS;
    let row: ScheduledRunCreationAttributes = { ...base, status: 'ran' };
    if (late) row = { ...base, status: 'missed', settledAt: now };
    else if (pausedAll(job.userId)) {
      row = { ...base, status: 'skipped', settledAt: now, error: PAUSED_SKIP_REASON };
    } else if (unsettled !== null) {
      row = { ...base, status: 'skipped', settledAt: now, blockedByRunId: unsettled.id };
    }
    const run = await ScheduledRun.create(row, { transaction });
    const next = job.schedule.kind === 'once' ? null : nextDue(job.schedule, job.timeZone, now);
    await job.update({ nextRunAt: next, enabled: next !== null && job.enabled }, { transaction });
    return { userId: job.userId, jobId: job.id, runId: run.id };
  });

// One pass: every due job acted on. Never throws.
export const fireDueJobs = async (now: Date): Promise<void> => {
  try {
    const due = await ScheduledJob.findAll({
      attributes: ['id'],
      where: { enabled: true, nextRunAt: { [Op.lte]: now } },
      order: [['nextRunAt', 'ASC']],
    });
    for (const { id } of due) {
      try {
        const fired = await fireJob(id, now);
        if (fired === null) continue;
        await pushRun(fired.userId, fired.runId);
        await pushJob(fired.userId, fired.jobId);
      } catch (error) {
        console.error(`Firing scheduled job ${id} failed`, error);
      }
    }
  } catch (error) {
    console.error('The scheduled job sweep failed', error);
  }
};
