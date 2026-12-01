import { Op } from 'sequelize';
import ScheduledJob from '../../database/models/ScheduledJob';
import ScheduledRun from '../../database/models/ScheduledRun';
import { HubToolError } from '../claude/tools/contract';
import { LibraryError } from '../library/errors';
import { seatCapsOf } from '../org/reach';
import type { SeatCap } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { pausedAll } from '../sessions/allHold';
import { dispatch } from '../sessions/dispatch';
import { hubAttachOf } from '../sessions/hubAttach';
import { reservePlaces } from '../sessions/places';
import { failRun } from './finish';
import { pushJob, pushRun } from './push';
import { scheduledRunText } from './runText';

/*
 * Starts the session of one run that is waiting. The run takes a place under the hub's limit on
 * running agents and its agent's seat cap first (sessions/places.ts, the same reservation a
 * dispatch by an agent takes); when none is free it stays waiting and the next sweep tries again.
 * The row is claimed (startedAt, and the id the session will have) before the dispatch, so two
 * attempts never start two sessions, and a hub that dies in between leaves a claim that settle.ts
 * ends as failed. The session is an ordinary one, started through dispatch() as the owner's own
 * first message is: the agent may dispatch others through its org lines, and git approvals apply.
 */

export type StartResult =
  | { kind: 'started'; sessionId: string }
  | { kind: 'waiting'; reason: string }
  | { kind: 'gone' }
  | { kind: 'failed' };

const SESSION_TITLE_PREFIX = 'Scheduled: ';
const NOT_STARTED_MESSAGE = 'The run could not be started';

// The start time of the job's previous run that started, for the brief's "previous run" line.
const previousStart = async (job: ScheduledJob, runId: number): Promise<Date | null> => {
  const last = await ScheduledRun.max<Date | null, ScheduledRun>('startedAt', {
    where: { jobId: job.id, userId: job.userId, id: { [Op.ne]: runId }, status: 'ran' },
  });
  return last ?? null;
};

// Why a dispatch refusal can be shown: a LibraryError and a HubToolError are written to be read.
const reasonOf = (error: unknown): string => {
  if (error instanceof LibraryError || error instanceof HubToolError) return error.message;
  console.error('Starting a scheduled run failed', error);
  return NOT_STARTED_MESSAGE;
};

// A place under the limits, or why none is free; any other failure is thrown.
const takePlace = async (
  userId: number,
  seat: SeatCap,
  maxRunningSessions: number,
): Promise<{ release: () => void } | { reason: string }> => {
  try {
    return { release: await reservePlaces(userId, seat, maxRunningSessions) };
  } catch (error) {
    if (error instanceof HubToolError) return { reason: error.message };
    throw error;
  }
};

export const startRun = async (runId: number, now: Date): Promise<StartResult> => {
  const run = await ScheduledRun.findByPk(runId);
  if (run === null || run.status !== 'ran' || run.startedAt !== null || run.settledAt !== null) {
    return { kind: 'gone' };
  }
  const { userId } = run;
  // Pause all holds a waiting run, never drops it: the first sweep after Resume all starts it
  if (pausedAll(userId)) return { kind: 'waiting', reason: 'Pause all is on' };
  const job =
    run.jobId === null ? null : await ScheduledJob.findOne({ where: { id: run.jobId, userId } });
  if (job === null) {
    // the job (or its agent or project) was deleted while the run waited: nothing was started, so
    // nothing is kept
    await ScheduledRun.destroy({
      where: { id: run.id, userId, startedAt: { [Op.is]: null }, settledAt: { [Op.is]: null } },
    });
    return { kind: 'gone' };
  }
  const seat = (await seatCapsOf(userId, [job.agentId])).get(job.agentId);
  if (seat === undefined) {
    await failRun(run, now, "The job's agent no longer exists");
    return { kind: 'failed' };
  }
  const { maxRunningSessions } = await hubSettings();
  const place = await takePlace(userId, seat, maxRunningSessions);
  if ('reason' in place) return { kind: 'waiting', reason: place.reason };
  try {
    const sessionId = crypto.randomUUID();
    const [claimed] = await ScheduledRun.update(
      { startedAt: now, sessionId },
      { where: { id: run.id, userId, startedAt: { [Op.is]: null }, settledAt: { [Op.is]: null } } },
    );
    if (claimed === 0) return { kind: 'gone' };
    await pushRun(userId, run.id);
    await pushJob(userId, job.id);
    try {
      await dispatch({
        userId,
        agentId: job.agentId,
        projectId: job.projectId,
        newSessionId: sessionId,
        title: `${SESSION_TITLE_PREFIX}${job.name}`,
        text: scheduledRunText({
          name: job.name,
          brief: job.brief,
          lastRunAt: await previousStart(job, run.id),
        }),
        attach: hubAttachOf,
      });
    } catch (error) {
      await failRun(run, now, reasonOf(error));
      return { kind: 'failed' };
    }
    return { kind: 'started', sessionId };
  } finally {
    place.release();
  }
};

// The runs waiting for a place, oldest first.
export const waitingRunIds = async (): Promise<Array<number>> => {
  const rows = await ScheduledRun.findAll({
    attributes: ['id'],
    where: { status: 'ran', startedAt: { [Op.is]: null }, settledAt: { [Op.is]: null } },
    order: [['id', 'ASC']],
  });
  return rows.map((row) => row.id);
};

// One pass over the waiting runs: each tries for a place. Never throws.
export const startWaitingRuns = async (now: Date): Promise<void> => {
  try {
    for (const id of await waitingRunIds()) {
      try {
        await startRun(id, now);
      } catch (error) {
        console.error(`Starting scheduled run ${id} failed`, error);
      }
    }
  } catch (error) {
    console.error('The scheduled run start sweep failed', error);
  }
};
