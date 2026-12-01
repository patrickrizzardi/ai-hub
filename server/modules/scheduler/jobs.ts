import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import AgentModel from '../../database/models/Agent';
import AgentProject from '../../database/models/AgentProject';
import ScheduledJob from '../../database/models/ScheduledJob';
import ScheduledRun from '../../database/models/ScheduledRun';
import { nextDue } from '../../../shared/utils/schedule';
import { PREVIEW_TIMES } from '../../../shared/validation/Scheduler';
import type {
  ScheduleInput,
  SchedulePreview,
  ScheduledJobInput,
  ScheduledJobUpdate,
  ScheduledJobView,
  ScheduledRunDetail,
} from '../../../shared/validation/Scheduler';
import { pausedAll } from '../sessions/allHold';
import { SchedulerError, invalidField, noSuchJob } from './errors';
import { viewsOfJobs } from './jobViews';
import { pushJob, pushRun } from './push';
import { findRunDetails } from './runViews';
import { namesOfJob, refreshRunNames } from './snapshot';
import { startRun } from './start';

/*
 * The owner's scheduled jobs: create, read, update, delete, Run now. Every function takes the
 * owner's userId and filters on it, so another user's job is a notFound; the agent and project must
 * be the owner's with the project attached to the agent, as a dispatch needs. The input is
 * validated by shared/validation/Scheduler.ts before it gets here. nextRunAt is worked out from now
 * whenever the schedule, the time zone or the on/off switch changes, so a job switched on again
 * never fires for the time it was off; an edit of the name, brief, agent or project leaves it.
 */

const ownedJob = async (
  userId: number,
  id: number,
  transaction?: Transaction,
): Promise<ScheduledJob> => {
  const job = await ScheduledJob.findOne({
    where: { id, userId },
    ...(transaction === undefined ? {} : { transaction, lock: transaction.LOCK.UPDATE }),
  });
  if (job === null) throw noSuchJob();
  return job;
};

const checkAgentAndProject = async (
  userId: number,
  agentId: number,
  projectId: number | null,
): Promise<void> => {
  if ((await AgentModel.count({ where: { id: agentId, userId } })) === 0) {
    throw invalidField('agentId', 'No such agent');
  }
  if (
    projectId !== null &&
    (await AgentProject.count({ where: { agentId, projectId, userId } })) === 0
  ) {
    throw invalidField('projectId', 'That project is not attached to the agent');
  }
};

// The first due time after now for an enabled job; refuses a schedule with none.
const firstRun = (schedule: ScheduleInput, timeZone: string, now: Date): Date => {
  const next = nextDue(schedule, timeZone, now);
  if (next === null) {
    throw invalidField(
      'schedule',
      schedule.kind === 'once' ? 'That time has already passed' : 'This schedule never runs',
    );
  }
  return next;
};

/*
 * A once job that its sweep fired (or missed) has turned itself off. A new schedule on it is the
 * owner asking it to run again (the editor says "Pick a new time to run it again"), so it goes
 * back on unless the update says otherwise. A Run now is not a firing: a once job that was only
 * ever run by hand, or switched off by the owner, stays off.
 */
const firedOnceJob = async (
  job: ScheduledJob,
  update: ScheduledJobUpdate,
  transaction: Transaction,
): Promise<boolean> =>
  update.schedule !== undefined &&
  update.enabled === undefined &&
  job.schedule.kind === 'once' &&
  !job.enabled &&
  job.nextRunAt === null &&
  (await ScheduledRun.count({
    where: { jobId: job.id, userId: job.userId, manual: false },
    transaction,
  })) > 0;

export const findJobs = async (userId: number): Promise<Array<ScheduledJobView>> =>
  viewsOfJobs(
    userId,
    await ScheduledJob.findAll({
      where: { userId },
      order: [
        ['name', 'ASC'],
        ['id', 'ASC'],
      ],
    }),
  );

export const findJob = async (userId: number, id: number): Promise<ScheduledJobView> => {
  const [view] = await viewsOfJobs(userId, [await ownedJob(userId, id)]);
  if (view === undefined) throw noSuchJob();
  return view;
};

export const createJob = async (
  userId: number,
  input: ScheduledJobInput,
  now: Date = new Date(),
): Promise<ScheduledJobView> => {
  await checkAgentAndProject(userId, input.agentId, input.projectId);
  const nextRunAt = input.enabled ? firstRun(input.schedule, input.timeZone, now) : null;
  const job = await ScheduledJob.create({
    userId,
    name: input.name,
    agentId: input.agentId,
    projectId: input.projectId,
    brief: input.brief,
    enabled: input.enabled,
    schedule: input.schedule,
    timeZone: input.timeZone,
    nextRunAt,
  });
  return findJob(userId, job.id);
};

export const updateJob = async (
  userId: number,
  id: number,
  update: ScheduledJobUpdate,
  now: Date = new Date(),
): Promise<ScheduledJobView> => {
  await sequelize.transaction(async (transaction) => {
    const job = await ownedJob(userId, id, transaction);
    const merged = {
      agentId: update.agentId ?? job.agentId,
      projectId: update.projectId === undefined ? job.projectId : update.projectId,
      schedule: update.schedule ?? job.schedule,
      timeZone: update.timeZone ?? job.timeZone,
      enabled: update.enabled ?? ((await firedOnceJob(job, update, transaction)) || job.enabled),
    };
    if (update.agentId !== undefined || update.projectId !== undefined) {
      await checkAgentAndProject(userId, merged.agentId, merged.projectId);
    }
    const timingChanged =
      update.schedule !== undefined ||
      update.timeZone !== undefined ||
      (update.enabled !== undefined && update.enabled !== job.enabled);
    const { nextRunAt: current } = job;
    let nextRunAt = current;
    if (timingChanged) {
      nextRunAt = merged.enabled ? firstRun(merged.schedule, merged.timeZone, now) : null;
    }
    await job.update(
      {
        ...(update.name === undefined ? {} : { name: update.name }),
        ...(update.brief === undefined ? {} : { brief: update.brief }),
        ...merged,
        nextRunAt,
      },
      { transaction },
    );
  });
  await pushJob(userId, id);
  return findJob(userId, id);
};

/*
 * Deletes the job. Its runs stay in History (approved frame 12): they take the job's last names
 * and the key sets their jobId to null. A run that was only waiting for a place never started
 * anything, so it is removed with the job, and a run already going or settled stays and finishes.
 * The job's row is locked first, so a sweep firing it is either done before or sees it gone.
 */
export const deleteJob = async (userId: number, id: number): Promise<void> => {
  await sequelize.transaction(async (transaction) => {
    const job = await ownedJob(userId, id, transaction);
    await refreshRunNames(job, transaction);
    await ScheduledRun.destroy({
      where: {
        jobId: id,
        userId,
        status: 'ran',
        startedAt: { [Op.is]: null },
        settledAt: { [Op.is]: null },
      },
      transaction,
    });
    await job.destroy({ transaction });
  });
};

const RUN_NOW_PAUSED_MESSAGE =
  'Pause all is on, so nothing starts. Resume all first, then Run now.';

/*
 * Run now: a run due now, whatever the job's schedule, and also when the job is off. Refused (409)
 * while a run of the job is going or waiting, while Pause all is on (nothing starts then), and
 * when no place under the running-agents limit is free right now: the owner asked for it at this moment, so it does not queue. The schedule is
 * not moved. The session is started before the answer, which is the run as it stands.
 */
export const runNow = async (userId: number, id: number): Promise<ScheduledRunDetail> => {
  const now = new Date();
  const run = await sequelize.transaction(async (transaction) => {
    const job = await ownedJob(userId, id, transaction);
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

// The next PREVIEW_TIMES due times of a schedule from now, for the picker's "Next run" line.
export const previewSchedule = (
  schedule: ScheduleInput,
  timeZone: string,
  now: Date = new Date(),
): SchedulePreview => {
  const times: Array<string> = [];
  let after = now;
  while (times.length < PREVIEW_TIMES) {
    const next = nextDue(schedule, timeZone, after);
    if (next === null) break;
    times.push(next.toISOString());
    after = next;
  }
  return { nextRunAt: times };
};
