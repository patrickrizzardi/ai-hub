import { QueryTypes } from 'sequelize';
import type { PauseAllState } from '../../../shared/validation/PauseAll';
import { sequelize } from '../../database/models';
import { publishRowUpdated } from '../library/rowUpdated';
import { hubAttachOf } from './hubAttach';
import { startInterrupted } from './startInterrupted';
import {
  heldCountOf,
  holdAllDeliveries,
  pausedAll,
  resumeAllDeliveries,
  runningCount,
  runningSessionIds,
  runningStarter,
  stopTurn,
} from './turns';
import { PROMPT_TAGS } from '../claude/promptTags';

/*
 * The owner's Pause all and Resume all (shared/validation/PauseAll.ts). Unlike a session's own
 * pause (pause.ts), which lets the run it is in finish, Pause all interrupts every running turn of
 * the user's sessions at once, through the same stop an interrupting message uses (turns.ts
 * stopTurn, startInterrupted), and the held state means no run starts after it, whoever sends what
 * (turns.ts: every message passes sendInto, holdNudge or register, which hold while the user's
 * pause stands, also for a session made after it).
 *
 * What each interrupted turn left undelivered, and a hub message telling the agent it was paused
 * mid-step and to carry on from where it stopped, is held as the session's first message, so
 * Resume all starts one run with them. A turn that ended on its own before the stop reached it
 * is not cut short and gets no note.
 *
 * The pause is held in process memory (turns.ts) where every delivery checks it, and stored in
 * users.allPausedAt (migration 123) so a restart comes back paused (restoreAllPauses). Memory is set
 * first and synchronously, so nothing starts while the write is awaited; a failed write undoes it.
 * Pauses and resumes of one user run one at a time. Resume all is the owner's own, so it takes no
 * place under the width limit or a seat's cap, like the owner's own sends.
 */

const PAUSE_NOTE = [
  'The owner paused all agents and the hub interrupted your previous step. A command that was',
  'running was killed part-way and may have left partial changes, even if its result says it was',
  'rejected; text you were still writing was discarded. Check the state before you continue.',
].join(' ');

const PAUSE_NOTE_BLOCK = `<${PROMPT_TAGS.hubNote}>
${PAUSE_NOTE}
</${PROMPT_TAGS.hubNote}>`;

const CARRY_ON_TEXT =
  'The owner paused all agents while you were in the middle of a step, and has now resumed them. ' +
  'Carry on from where you stopped.';

const order = new Map<number, Promise<unknown>>();

const inUserOrder = async <T>(userId: number, work: () => Promise<T>): Promise<T> => {
  const result = (order.get(userId) ?? Promise.resolve()).catch(() => undefined).then(work);
  order.set(userId, result);
  return result;
};

const timeOf = async (userId: number): Promise<Date | null> => {
  const rows = await sequelize.query<{ allPausedAt: Date | null }>(
    `SELECT "allPausedAt" FROM "users" WHERE "id" = :userId`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  return rows[0]?.allPausedAt ?? null;
};

// The user's owner-wide pause as it stands; the answer of GET /pause-all and of both writes.
export const findPauseAll = async (userId: number): Promise<PauseAllState> => ({
  allPaused: pausedAll(userId),
  pausedAt: pausedAll(userId) ? ((await timeOf(userId))?.toISOString() ?? null) : null,
  running: runningCount(userId),
  held: heldCountOf(userId),
});

const publishState = async (userId: number): Promise<PauseAllState> => {
  const row = await findPauseAll(userId);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'pauseAll', row });
  return row;
};

// Interrupts one session's running turn and holds what it left (see the header); true when a turn
// was running.
const interruptForPause = async (sessionId: string): Promise<boolean> => {
  const starter = runningStarter(sessionId);
  const stopping = stopTurn(sessionId);
  if (starter === undefined || stopping === null) return false;
  const stopped = await stopping;
  const cut = stopped.cancelled && stopped.unopened === undefined;
  startInterrupted(stopped, {
    ...starter.owner,
    text: cut ? CARRY_ON_TEXT : null,
    start: starter.start,
    emit: hubAttachOf(sessionId),
    onSent: undefined,
    from: null,
    note: PAUSE_NOTE_BLOCK,
  });
  return true;
};

/*
 * Pause all (see the header): the fresh state once every run that was open has been interrupted and
 * ended. Pausing again while paused interrupts whatever runs (nothing should) and changes nothing
 * else. O(running sessions) time.
 */
export const pauseAll = async (userId: number): Promise<PauseAllState> =>
  inUserOrder(userId, async () => {
    const was = pausedAll(userId);
    holdAllDeliveries(userId);
    try {
      await sequelize.query(
        `UPDATE "users" SET "allPausedAt" = COALESCE("allPausedAt", now()) WHERE "id" = :userId`,
        { replacements: { userId } },
      );
    } catch (error) {
      if (!was) resumeAllDeliveries(userId);
      throw error;
    }
    const outcomes = await Promise.allSettled(runningSessionIds(userId).map(interruptForPause));
    const failed = outcomes.filter((outcome) => outcome.status === 'rejected');
    if (failed.length > 0) {
      console.error(`Interrupting ${failed.length} sessions for Pause all failed`, failed);
    }
    const row = await publishState(userId);
    if (failed.length > 0) {
      throw new Error(
        `Pause all holds, but ${failed.length} runs could not be interrupted cleanly`,
      );
    }
    return row;
  });

/*
 * Resume all (see the header): ends the owner-wide pause and hands every held queue over, in order,
 * so the agents carry on; sessions paused on their own stay paused.
 */
export const resumeAll = async (userId: number): Promise<PauseAllState> =>
  inUserOrder(userId, async () => {
    await sequelize.query(`UPDATE "users" SET "allPausedAt" = NULL WHERE "id" = :userId`, {
      replacements: { userId },
    });
    resumeAllDeliveries(userId);
    return publishState(userId);
  });

// Mirrors every stored owner-wide pause before the hub answers anything (pause.ts restorePauses).
export const restoreAllPauses = async (): Promise<void> => {
  const rows = await sequelize.query<{ id: number }>(
    `SELECT "id" FROM "users" WHERE "allPausedAt" IS NOT NULL`,
    { type: QueryTypes.SELECT },
  );
  for (const { id } of rows) holdAllDeliveries(Number(id));
};
