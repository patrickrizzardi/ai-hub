import { QueryTypes } from 'sequelize';
import type { PauseAllState } from '../../../shared/validation/PauseAll';
import { sequelize } from '../../database/models';
import { hasListener, publishRowUpdated } from '../library/rowUpdated';
import { holdAllDeliveries, holdEverySessionAfterRestart, pausedAll } from './allHold';
import { interruptAndHold, pauseAtToolBoundary } from './holdInterrupt';
import { killAtToolBoundary, killForOwner } from './kill';
import { publishSessionUpdated } from './sessions';
import { hasToolCall } from './toolCalls';
import {
  dropAllHeld,
  heldByOwnPause,
  heldByPauseAll,
  heldCountOf,
  onCountsChange,
  resumeAllDeliveries,
  runningCount,
  runningCoveredIds,
  runningSessionIds,
} from './turns';
import { ensureHeldStarters } from './heldRestore';
import { endQueuedVerifiersOf } from './verifierQueue';

/*
 * The owner's Pause all, Stop all, Kill all and Resume all (shared/validation/PauseAll.ts,
 * shared/validation/AgentControls.ts for what each verb does). Pause all and Stop all hold the
 * sessions that have a run open when they are pressed and no others. A held session starts no run,
 * whoever sends what (turns.ts: every message passes sendInto, holdNudge or register, which hold
 * while the owner-wide hold covers the session); a session the hold does not cover, an idle or done
 * one, is handled as if there were no hold, and a second press, of either verb, adds the sessions
 * that run by then; the hold covers the union of what its presses covered. They differ in the step each running session
 * is in: Pause all lets its running tool call finish and ends the step there, losing nothing
 * (holdInterrupt.ts pauseAtToolBoundary); Stop all interrupts it now, through the same stop an
 * interrupting message uses (turns.ts stopTurn, startInterrupted). Kill all cancels every running session with no report up and drops everything
 * held, the holds included. A "let this finish" list (`letFinish`) spares sessions from the
 * interrupt of Stop all and the cancel of Kill all until their running tool call ends.
 *
 * What each interrupted turn left undelivered, and a hub message telling the agent it was stopped
 * or paused mid-step and to carry on from where it stopped, is held as the session's first message,
 * so Resume all starts one run with them. A turn that ended on its own before the stop reached it is
 * not cut short and gets no note.
 *
 * Resume all ends the owner-wide hold and the owner's own holds on every session of the user, and
 * hands every held queue over in order; a session an agent holds stays held (holdRules.ts).
 *
 * The hold is held in process memory (turns.ts) where every delivery checks it, and stored in
 * users.allPausedAt (migration 125) so a restart comes back held (restoreAllPauses); which verb set
 * it, and which sessions it covers, are memory only: after a restart it covers every session of the
 * user and reads Stop, since the restart ended every run and nothing says which sessions it held.
 * Memory is set first and synchronously, so nothing starts while the write is awaited; a failed write
 * undoes it. The user's verbs run one at a time. Resume all is the owner's own, so it takes no place
 * under the width limit or a seat's cap, like the owner's own sends.
 */

const order = new Map<number, Promise<unknown>>();

// How many runs were open when this hold began, per user, gone once it ends. With `running` it gives
// the bar's "N of M stopped": M is this, N is M minus what still runs.
const toStopByUser = new Map<number, number>();

// The sessions whose running step this Stop all interrupted, per user, gone once the hold ends: their
// rows read "step stopped at <time>".
const interruptedByUser = new Map<number, Set<string>>();

// Which verb set the user's hold; Pause all unless a Stop all came after it.
const kindByUser = new Map<number, 'pause' | 'stop'>();

// When each user's hold began (users.allPausedAt), in memory so the state is read from memory whole.
const pausedAtByUser = new Map<number, Date>();

const endPauseProgress = (userId: number): void => {
  toStopByUser.delete(userId);
  pausedAtByUser.delete(userId);
  interruptedByUser.delete(userId);
  kindByUser.delete(userId);
};

// Each session the hold is still stopping or holds, for the Sessions page's rows. O(sessions) time.
const sessionsOf = (userId: number): PauseAllState['sessions'] => {
  if (!pausedAll(userId)) return [];
  const cut = interruptedByUser.get(userId) ?? new Set<string>();
  const stopping = runningCoveredIds(userId).map((sessionId) => ({
    sessionId,
    stopping: true,
    waiting: 0,
    cut: false,
  }));
  const stoppingIds = new Set(stopping.map((entry) => entry.sessionId));
  const held = heldByPauseAll(userId)
    .filter((entry) => !stoppingIds.has(entry.sessionId))
    .map((entry) => ({
      ...entry,
      stopping: false,
      cut: cut.has(entry.sessionId),
    }));
  return [...stopping, ...held];
};

const inUserOrder = async <T>(userId: number, work: () => Promise<T>): Promise<T> => {
  const result = (order.get(userId) ?? Promise.resolve()).catch(() => undefined).then(work);
  order.set(userId, result);
  return result;
};

// Of these sessions, the ones set aside (retired, which never count as held) and the ones whose hold
// came from a Stop, in one query.
const standingOf = async (
  sessionIds: Array<string>,
): Promise<{ retired: Set<string>; stopped: Set<string> }> => {
  if (sessionIds.length === 0) return { retired: new Set(), stopped: new Set() };
  const rows = await sequelize.query<{ id: string; retired: boolean; holdStopped: boolean }>(
    `SELECT "id", "retired", "holdStopped" FROM "sessions" WHERE "id" = ANY($1::uuid[])`,
    { bind: [sessionIds], type: QueryTypes.SELECT },
  );
  return {
    retired: new Set(rows.filter((row) => row.retired).map((row) => row.id)),
    stopped: new Set(rows.filter((row) => row.holdStopped).map((row) => row.id)),
  };
};

/*
 * The user's owner-wide hold as it stands; the answer of GET /pause-all and of every verb. Every
 * field that says whether the hold stands (allPaused, kind, pausedAt, toStop, running, held, the
 * session lists) is read from memory in the first, synchronous part, before the one await, so a Pause
 * all or Resume all that lands during the await cannot mix into it; the await only learns which of
 * the sessions read are retired or stopped.
 */
export const findPauseAll = async (userId: number): Promise<PauseAllState> => {
  const allPaused = pausedAll(userId);
  const kind = allPaused ? (kindByUser.get(userId) ?? 'stop') : null;
  const pausedAt = allPaused ? (pausedAtByUser.get(userId)?.toISOString() ?? null) : null;
  const toStop = allPaused ? (toStopByUser.get(userId) ?? 0) : 0;
  // while a hold stands, the runs it covers: one that started for a session it does not cover is
  // not one it is still stopping
  const running = allPaused ? runningCoveredIds(userId).length : runningCount(userId);
  const held = heldCountOf(userId);
  const own = heldByOwnPause(userId);
  const sessions = sessionsOf(userId);
  const { retired, stopped } = await standingOf([
    ...own.map(({ sessionId }) => sessionId),
    ...sessions.map(({ sessionId }) => sessionId),
  ]);
  const ownPaused = own
    .filter(({ sessionId }) => !retired.has(sessionId))
    .map(({ sessionId, waiting, owner }) => ({
      sessionId,
      waiting,
      owner,
      stopped: stopped.has(sessionId),
    }));
  const waitingOfRetired = [...own, ...sessions]
    .filter(({ sessionId }) => retired.has(sessionId))
    .reduce((total, { waiting }) => total + waiting, 0);
  return {
    allPaused,
    kind,
    pausedAt,
    toStop,
    running,
    held: held - waitingOfRetired,
    sessions: sessions.filter(({ sessionId }) => !retired.has(sessionId)),
    pausedOwn: ownPaused.length,
    ownPaused,
  };
};

// Which read began last, per user, and the last one pushed: a push whose read began before one
// already pushed is dropped, so a slower earlier read never lands after a later state.
const lastReadBegun = new Map<number, number>();
const lastReadPushed = new Map<number, number>();

const publishState = async (userId: number): Promise<PauseAllState> => {
  const readNumber = (lastReadBegun.get(userId) ?? 0) + 1;
  lastReadBegun.set(userId, readNumber);
  const row = await findPauseAll(userId);
  if (readNumber > (lastReadPushed.get(userId) ?? 0)) {
    lastReadPushed.set(userId, readNumber);
    publishRowUpdated(userId, { type: 'rowUpdated', kind: 'pauseAll', row });
  }
  return row;
};

// The user's hold, in memory first and then stored; a failed write undoes the memory.
const beginHold = async (userId: number, kind: 'pause' | 'stop'): Promise<void> => {
  const was = pausedAll(userId);
  const coveredBefore = runningCoveredIds(userId).length;
  holdAllDeliveries(userId, runningSessionIds(userId));
  // a press while held adds the runs it newly covers to the bar's total (the runs it already
  // covered are counted), so "stopped of toStop" stays true
  toStopByUser.set(
    userId,
    (was ? (toStopByUser.get(userId) ?? 0) : 0) + runningCoveredIds(userId).length - coveredBefore,
  );
  if (!was || kind === 'stop') kindByUser.set(userId, kind);
  const startedAt = pausedAtByUser.get(userId) ?? new Date();
  pausedAtByUser.set(userId, startedAt);
  try {
    const [stored] = await sequelize.query<{ allPausedAt: Date }>(
      `UPDATE "users" SET "allPausedAt" = COALESCE("allPausedAt", :startedAt) WHERE "id" = :userId
       RETURNING "allPausedAt"`,
      { replacements: { userId, startedAt }, type: QueryTypes.SELECT },
    );
    if (stored === undefined) throw new Error(`User ${userId} not found for the hold`);
    pausedAtByUser.set(userId, new Date(stored.allPausedAt));
  } catch (error) {
    if (!was) {
      resumeAllDeliveries(userId);
      endPauseProgress(userId);
    }
    throw error;
  }
  // the client's bar counts up from here: every run that is open now is one to stop
  await publishState(userId);
};

// Reports the interrupts that failed, after the state is pushed: the hold stands, so the answer is
// an error that says so, not a state that reads as done.
const settleInterrupts = async (
  userId: number,
  outcomes: Array<PromiseSettledResult<unknown>>,
  verb: string,
): Promise<PauseAllState> => {
  const failed = outcomes.filter((outcome) => outcome.status === 'rejected');
  if (failed.length > 0) {
    console.error(`Interrupting ${failed.length} sessions for ${verb} failed`, failed);
  }
  const row = await publishState(userId);
  if (failed.length > 0) {
    throw new Error(`${verb} holds, but ${failed.length} runs could not be interrupted cleanly`);
  }
  return row;
};

/*
 * Pause all (see the header): holds the sessions that have a run open now and lets each running tool
 * call finish, then ends that run there, losing nothing. Answers once the hold stands and every running session is armed,
 * not when they have ended: a tool call can run long, and the state is pushed as each run ends
 * (onCountsChange). Pausing again while held arms whatever runs. O(running sessions) time.
 */
export const pauseAll = async (userId: number): Promise<PauseAllState> =>
  inUserOrder(userId, async () => {
    await beginHold(userId, 'pause');
    for (const sessionId of runningCoveredIds(userId)) {
      pauseAtToolBoundary(sessionId, userId, 'owner');
    }
    return publishState(userId);
  });

/*
 * Stop all (see the header): holds the sessions that have a run open now and interrupts each running
 * step now, except the sessions in `letFinish`, which are paused instead (their running tool call
 * finishes, then the run ends); a listed session with no tool call open is interrupted now. The fresh
 * state once every run that was open has been interrupted and ended, the paused ones aside. Stopping
 * again while held holds and interrupts whatever runs then. O(running sessions) time.
 */
export const stopAll = async (
  userId: number,
  letFinish: ReadonlySet<string> = new Set(),
): Promise<PauseAllState> =>
  inUserOrder(userId, async () => {
    await beginHold(userId, 'stop');
    const outcomes = await Promise.allSettled(
      runningCoveredIds(userId).map(async (sessionId) => {
        if (letFinish.has(sessionId) && hasToolCall(sessionId)) {
          pauseAtToolBoundary(sessionId, userId, 'owner');
          return;
        }
        await interruptAndHold(sessionId, 'stop', 'owner', () => {
          const interrupted = interruptedByUser.get(userId) ?? new Set<string>();
          interrupted.add(sessionId);
          interruptedByUser.set(userId, interrupted);
        });
        await publishState(userId);
      }),
    );
    return settleInterrupts(userId, outcomes, 'Stop all');
  });

// Ends the stored hold of every session of the user, the owner's and the agents', and answers the ids
// that had one.
const clearStoredHolds = async (userId: number): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `UPDATE "sessions"
       SET "paused" = false, "ownerHold" = false, "agentHold" = false, "pausedBy" = NULL,
           "pausedByAgentId" = NULL, "holdStopped" = false
     WHERE "userId" = :userId AND "paused"
     RETURNING "id"`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
};

/*
 * Kill all (see the header): every running session of the user is cancelled with no report sent up,
 * except the sessions in `letFinish`, whose running tool call finishes first (their output kept) and
 * which are then cancelled the same way; a listed session with no tool call open is cancelled now.
 * Every hold ends, the owner-wide one, the owner's per-agent ones and the agents', and the messages
 * they held are dropped. O(sessions) time.
 */
export const killAll = async (
  userId: number,
  letFinish: ReadonlySet<string> = new Set(),
): Promise<PauseAllState> =>
  inUserOrder(userId, async () => {
    const running = runningSessionIds(userId);
    const now = running.filter((sessionId) => !letFinish.has(sessionId) || !hasToolCall(sessionId));
    await killForOwner(userId, now);
    await endQueuedVerifiersOf(userId, 'all');
    for (const sessionId of running.filter((id) => !now.includes(id))) {
      // killForOwner at the tool call's end, or at the turn's end when that comes first
      killAtToolBoundary(userId, sessionId);
    }
    await sequelize.query(`UPDATE "users" SET "allPausedAt" = NULL WHERE "id" = :userId`, {
      replacements: { userId },
    });
    dropAllHeld(userId);
    endPauseProgress(userId);
    for (const sessionId of await clearStoredHolds(userId)) {
      publishSessionUpdated(userId, sessionId);
    }
    return publishState(userId);
  });

/*
 * Resume all (see the header): ends the owner-wide hold and the owner's own holds on every session of
 * the user and hands every held queue over, in order, so the agents carry on; a session an agent
 * holds stays held, with its flag.
 */
export const resumeAll = async (userId: number): Promise<PauseAllState> =>
  inUserOrder(userId, async () => {
    // restored holds get their starters first; one that cannot get it is left out (heldRestore.ts)
    await ensureHeldStarters(userId);
    await sequelize.query(`UPDATE "users" SET "allPausedAt" = NULL WHERE "id" = :userId`, {
      replacements: { userId },
    });
    const freed = await sequelize.query<{ id: string }>(
      `UPDATE "sessions"
         SET "ownerHold" = false, "paused" = "agentHold",
             "holdStopped" = ("agentHold" AND "holdStopped")
       WHERE "userId" = :userId AND "ownerHold"
       RETURNING "id"`,
      { replacements: { userId }, type: QueryTypes.SELECT },
    );
    resumeAllDeliveries(userId);
    endPauseProgress(userId);
    for (const { id } of freed) publishSessionUpdated(userId, id);
    return publishState(userId);
  });

/*
 * Runs starting and ending and messages being held change the counts the bar shows (running,
 * held), so they are pushed too, coalesced per user into one push a moment later: a burst of agents
 * starting or ending is one push. Nothing is read while the user has no client open.
 */
const COUNT_PUSH_DELAY_MS = 200;
const pushScheduled = new Set<number>();

onCountsChange((userId) => {
  if (pushScheduled.has(userId) || !hasListener(userId)) return;
  pushScheduled.add(userId);
  setTimeout(() => {
    pushScheduled.delete(userId);
    publishState(userId).catch((error: unknown) => {
      console.error('Pushing the Pause all counts failed', error);
    });
  }, COUNT_PUSH_DELAY_MS).unref();
});

// Mirrors every stored owner-wide hold, as one covering every session (see the header), before the hub
// answers anything (main.ts, after pause.ts restorePauses).
export const restoreAllPauses = async (): Promise<void> => {
  const rows = await sequelize.query<{ id: number; allPausedAt: Date }>(
    `SELECT "id", "allPausedAt" FROM "users" WHERE "allPausedAt" IS NOT NULL`,
    { type: QueryTypes.SELECT },
  );
  for (const { id, allPausedAt } of rows) {
    holdEverySessionAfterRestart(Number(id));
    pausedAtByUser.set(Number(id), new Date(allPausedAt));
  }
};
