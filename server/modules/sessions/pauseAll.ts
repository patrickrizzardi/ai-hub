import { QueryTypes } from 'sequelize';
import type { PauseAllState } from '../../../shared/validation/PauseAll';
import { sequelize } from '../../database/models';
import { hasListener, publishRow } from '../library/rowUpdated';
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
  runningCount,
  runningSessionIds,
} from './turns';
import { resumeAllDeliveries } from './heldHandOver';
import { ensureHeldStarters } from './heldRestore';
import { endQueuedVerifiersOf } from './verifierQueue';
import { runningByProjectOf } from './runningByProject';
import { runningLeadIdsOf } from './runningLeads';

/*
 * The owner's Pause all, Stop all, Kill all and Resume all (shared/validation/PauseAll.ts,
 * shared/validation/AgentControls.ts for what each verb does). Pause all and Stop all hold every
 * session of the user, an idle or done one included. A held session starts no run, whoever sends
 * what (turns.ts: every message passes sendInto, holdNudge or register, which hold while the
 * owner-wide hold stands; register is the one place a run starts). A second press, of either verb,
 * holds nothing more. They differ in the step each running session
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
 * Resume all ends the owner-wide hold and every hold on every session of the user, the owner's own
 * and the ones agents set with pause_agent or stop_agent, and hands every held queue over in order
 * (holdRules.ts: the owner releases anything). Only the owner's per-agent Resume and a lead's
 * resume_agent are narrower: they act on one session and what it held.
 *
 * The hold is held in process memory (turns.ts) where every delivery checks it, and stored in
 * users.allPausedAt (migration 125) and users.allPausedKind (the verb that set it) so a restart
 * comes back held as the same verb (restoreAllPauses). A hold stored before allPausedKind existed
 * has no kind and reads Stop.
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
  const stopping = runningSessionIds(userId).map((sessionId) => ({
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
  const runningIds = runningSessionIds(userId);
  const held = heldCountOf(userId);
  const own = heldByOwnPause(userId);
  const sessions = sessionsOf(userId);
  const [{ retired, stopped }, runningByProject, runningLeadIds] = await Promise.all([
    standingOf([
      ...own.map(({ sessionId }) => sessionId),
      ...sessions.map(({ sessionId }) => sessionId),
    ]),
    runningByProjectOf(userId, runningIds),
    runningLeadIdsOf(userId, runningIds),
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
    running: runningIds.length,
    runningIds,
    runningLeadIds,
    runningByProject,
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
    publishRow(userId, 'pauseAll', row);
  }
  return row;
};

// The user's hold, in memory first and then stored; a failed write undoes the memory.
const beginHold = async (userId: number, kind: 'pause' | 'stop'): Promise<void> => {
  const was = pausedAll(userId);
  holdAllDeliveries(userId);
  if (!was) toStopByUser.set(userId, runningCount(userId));
  if (!was || kind === 'stop') kindByUser.set(userId, kind);
  const startedAt = pausedAtByUser.get(userId) ?? new Date();
  pausedAtByUser.set(userId, startedAt);
  try {
    const [stored] = await sequelize.query<{ allPausedAt: Date }>(
      `UPDATE "users" SET "allPausedAt" = COALESCE("allPausedAt", :startedAt),
         "allPausedKind" = :holdKind
       WHERE "id" = :userId
       RETURNING "allPausedAt"`,
      {
        replacements: { userId, startedAt, holdKind: kindByUser.get(userId) ?? 'stop' },
        type: QueryTypes.SELECT,
      },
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
 * Pause all (see the header): holds every session and lets each running tool
 * call finish, then ends that run there, losing nothing. Answers once the hold stands and every running session is armed,
 * not when they have ended: a tool call can run long, and the state is pushed as each run ends
 * (onCountsChange). Pausing again while held arms whatever runs. O(running sessions) time.
 */
export const pauseAll = async (userId: number): Promise<PauseAllState> =>
  inUserOrder(userId, async () => {
    await beginHold(userId, 'pause');
    for (const sessionId of runningSessionIds(userId)) {
      pauseAtToolBoundary(sessionId, userId, 'owner');
    }
    return publishState(userId);
  });

/*
 * Stop all (see the header): holds every session and interrupts each running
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
      runningSessionIds(userId).map(async (sessionId) => {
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
    await sequelize.query(
      `UPDATE "users" SET "allPausedAt" = NULL, "allPausedKind" = NULL WHERE "id" = :userId`,
      {
        replacements: { userId },
      },
    );
    dropAllHeld(userId);
    endPauseProgress(userId);
    for (const sessionId of await clearStoredHolds(userId)) {
      publishSessionUpdated(userId, sessionId);
    }
    return publishState(userId);
  });

/*
 * Resume all (see the header): ends the owner-wide hold and every stored hold on the user's sessions,
 * the agents' included (flags, cascade marker, setter and stop mark), and hands every held queue over,
 * in order, so the agents carry on.
 */
export const resumeAll = async (userId: number): Promise<PauseAllState> =>
  inUserOrder(userId, async () => {
    // restored holds get their starters first; one that cannot get it is left out (heldRestore.ts)
    await ensureHeldStarters(userId);
    await sequelize.query(
      `UPDATE "users" SET "allPausedAt" = NULL, "allPausedKind" = NULL WHERE "id" = :userId`,
      {
        replacements: { userId },
      },
    );
    const freed = await clearStoredHolds(userId);
    resumeAllDeliveries(userId);
    endPauseProgress(userId);
    for (const id of freed) publishSessionUpdated(userId, id);
    return publishState(userId);
  });

/*
 * Runs starting and ending and messages being held change the counts the bar shows (running,
 * held), so they are pushed too, coalesced per user into one push a moment later: a burst of agents
 * starting or ending is one push. Nothing is read while the user has no client open.
 */
const COUNT_PUSH_DELAY_MS = 200;
const pushTimers = new Map<number, ReturnType<typeof setTimeout>>();
const pushesRunning = new Set<Promise<void>>();

const pushCounts = (userId: number): void => {
  const running: Promise<void> = publishState(userId)
    .then(() => undefined)
    .catch((error: unknown) => {
      console.error('Pushing the Pause all counts failed', error);
    })
    .finally(() => pushesRunning.delete(running));
  pushesRunning.add(running);
};

onCountsChange((userId) => {
  if (pushTimers.has(userId) || !hasListener(userId)) return;
  const timer = setTimeout(() => {
    pushTimers.delete(userId);
    pushCounts(userId);
  }, COUNT_PUSH_DELAY_MS);
  timer.unref();
  pushTimers.set(userId, timer);
});

export const flushCountPushes = (): Array<Promise<void>> => {
  for (const [userId, timer] of pushTimers) {
    clearTimeout(timer);
    pushTimers.delete(userId);
    pushCounts(userId);
  }
  return [...pushesRunning];
};

// Mirrors every stored owner-wide hold, as one covering every session (see the header), before the hub
// answers anything (main.ts, after pause.ts restorePauses).
export const restoreAllPauses = async (): Promise<void> => {
  const rows = await sequelize.query<{
    id: number;
    allPausedAt: Date;
    allPausedKind: 'pause' | 'stop' | null;
  }>(`SELECT "id", "allPausedAt", "allPausedKind" FROM "users" WHERE "allPausedAt" IS NOT NULL`, {
    type: QueryTypes.SELECT,
  });
  for (const { id, allPausedAt, allPausedKind } of rows) {
    holdEverySessionAfterRestart(Number(id));
    pausedAtByUser.set(Number(id), new Date(allPausedAt));
    kindByUser.set(Number(id), allPausedKind ?? 'stop');
  }
};
