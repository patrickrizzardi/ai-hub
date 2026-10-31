import type { UUID } from 'node:crypto';
import { publicMessage, TurnError } from '../claude/execute';
import type { Turn, TurnPrompt, TurnResult } from '../claude/execute';
import { sessionIdle, sessionRunning } from './liveAgents';
import { openRun } from './runLog';

/*
 * The turns running in this process, by session id: at most one per session. A message for a
 * session whose turn is still running is folded into it (Turn.send); otherwise it starts a new
 * turn. Process memory, so a restart forgets them; the turns themselves die with the process too.
 *
 * deliver is synchronous from the lookup to the registration, so two messages for one session can
 * never start two turns. When a turn ends with messages the model never received, they are
 * delivered again the same way, unless the turn was cancelled, which drops them with it, or an
 * interrupt stopped it (stopTurn), which hands them to the interrupt to carry into the next turn.
 *
 * Each running turn is kept with its user, so the hub can count how many runs one user has going
 * (runningCount, the dispatch tool's width limit), and with its agent, so liveAgents.ts can say
 * which agents have a running session.
 *
 * A session is busy while a turn runs or while a message for it is being handed over (holdSession,
 * taken by dispatch.ts for the whole hand-over: the relevance pick and an interrupt's stop
 * included). It settles the moment it is neither, and only then: an interrupt's gap between the
 * stopped turn and the next, or a re-delivery of undelivered messages, never counts as settled.
 * Two signals go to whoever listens (sessions/reports.ts): every turn's end, with its outcome and
 * how long it ran, and every settle, always after the end of the turn that caused it.
 *
 * deliver and startAfterStop tell their caller the id of the message they took (OnSent): the id
 * send() returned for a message that went into the running turn, else the openingId minted here for
 * the turn they start, so the sender can be answered before any event of the message's turn.
 *
 * Every turn started here is also recorded in the runs table (runLog.ts): its row is opened when
 * the turn starts and closed when the turn ends, under the run id the turn is started with, so
 * what this map holds in memory is also on record after a restart.
 */

interface Running {
  turn: Turn;
  userId: number;
}

const running = new Map<string, Running>();

// Turns an interrupt has stopped: their undelivered messages are the interrupt's, not deliver's.
const stopped = new WeakSet<Turn>();

// Hand-overs in progress per session (holdSession).
const holds = new Map<string, number>();

// When each busy session's current stretch of work began; cleared when it settles.
const busySince = new Map<string, number>();

// A session, the user it belongs to and its agent: who a turn is counted against (runningCount) and
// which agent it makes live (liveAgents.ts).
export interface Owned {
  sessionId: string;
  userId: number;
  agentId: number;
}

// One turn's end. result is null when the turn failed, with the reason that is safe to show.
export interface TurnEnded {
  sessionId: string;
  userId: number;
  result: TurnResult | null;
  failure: string | null;
  // stopped by an interrupt (stopTurn) rather than by a plain cancel
  interrupted: boolean;
  // stopped by the hub's stall watchdog (claude/runWatch.ts), whether it wound down or was killed
  stalled: boolean;
}

type EndListener = (ended: TurnEnded) => void;
type SettleListener = (sessionId: string, busyMs: number) => void;

const endListeners = new Set<EndListener>();
const settleListeners = new Set<SettleListener>();

export const onTurnEnd = (listener: EndListener): void => {
  endListeners.add(listener);
};

export const onSettled = (listener: SettleListener): void => {
  settleListeners.add(listener);
};

// Starts a turn of the session with this first message: resume false only for a session's very
// first turn, which creates its transcript. carried: the ids of earlier messages the first message
// holds, reported delivered when it starts (claude/execute.ts). runId: the id the turn's run is
// recorded under, which its API requests carry too. openingId: the id the first message is stamped
// with, the one the sender was told (OnSent).
export type StartTurn = (
  prompt: TurnPrompt,
  resume: boolean,
  carried: Array<string>,
  ids: { runId: string; openingId: UUID },
) => Turn;

// Told the id of the message a deliver or startAfterStop took: once, synchronously, before the turn
// it starts begins (so before any event of it), or right after the running turn's send() returned
// the id (so before that turn can report the message delivered).
export type OnSent = (id: string) => void;

// Who a message is for, and who is told its id.
export interface Delivery extends Owned {
  onSent?: OnSent | undefined;
}

export const runningTurn = (sessionId: string): Turn | undefined => running.get(sessionId)?.turn;

// How many of the user's sessions have a turn running in this process.
export const runningCount = (userId: number): number => {
  let count = 0;
  for (const entry of running.values()) if (entry.userId === userId) count += 1;
  return count;
};

// The ids of the user's sessions that have a turn running in this process (a seat's cap, hubOps.ts).
export const runningSessionIds = (userId: number): Array<string> => {
  const ids: Array<string> = [];
  for (const [sessionId, entry] of running) if (entry.userId === userId) ids.push(sessionId);
  return ids;
};

export const isBusy = (sessionId: string): boolean =>
  running.has(sessionId) || holds.has(sessionId);

// How long the session has been busy without a pause; null when it is not busy.
export const busyFor = (sessionId: string): number | null => {
  const since = busySince.get(sessionId);
  return since === undefined ? null : Date.now() - since;
};

const markBusy = (sessionId: string): void => {
  if (!busySince.has(sessionId)) busySince.set(sessionId, Date.now());
};

const settleIfIdle = (sessionId: string): void => {
  if (isBusy(sessionId)) return;
  const since = busySince.get(sessionId);
  busySince.delete(sessionId);
  const busyMs = since === undefined ? 0 : Date.now() - since;
  for (const listener of settleListeners) listener(sessionId, busyMs);
};

/*
 * Marks a message for the session as being handed over; the returned function ends that, once.
 * Taken before the hand-over's first await, so a session that is about to get a turn is never seen
 * settled in between.
 */
export const holdSession = (sessionId: string): (() => void) => {
  holds.set(sessionId, (holds.get(sessionId) ?? 0) + 1);
  markBusy(sessionId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holds.get(sessionId) ?? 1) - 1;
    if (left === 0) holds.delete(sessionId);
    else holds.set(sessionId, left);
    settleIfIdle(sessionId);
  };
};

// The first message of a turn, how the turn is resumed, and the ids it carries (StartTurn).
interface Opening {
  prompt: TurnPrompt;
  resume: boolean;
  carried: Array<string>;
}

const register = (
  { sessionId, userId, agentId, onSent }: Delivery,
  start: StartTurn,
  { prompt, resume, carried }: Opening,
): void => {
  const runId = crypto.randomUUID();
  const openingId = crypto.randomUUID();
  onSent?.(openingId);
  const turn = start(prompt, resume, carried, { runId, openingId });
  running.set(sessionId, { turn, userId });
  sessionRunning({ sessionId, userId, agentId });
  markBusy(sessionId);
  const record = openRun({ runId, sessionId, userId });
  const settle = (): void => {
    if (running.get(sessionId)?.turn === turn) {
      running.delete(sessionId);
      sessionIdle({ sessionId, userId, agentId });
    }
  };
  const ended = (
    end: Omit<TurnEnded, 'sessionId' | 'userId' | 'interrupted' | 'stalled'>,
    stalled: boolean,
  ): void => {
    const event = { sessionId, userId, interrupted: stopped.has(turn), stalled, ...end };
    record.close(event);
    for (const listener of endListeners) listener(event);
    settleIfIdle(sessionId);
  };
  // the runner has already emitted the error event when done rejects
  turn.done.then(
    (result) => {
      settle();
      if (!result.cancelled && !stopped.has(turn)) {
        for (const message of result.undelivered) {
          deliver({ sessionId, userId, agentId }, message.text, start, true);
        }
      }
      ended({ result, failure: null }, result.stalled);
    },
    (error: unknown) => {
      settle();
      ended(
        // the same text the run's error event carried
        { result: null, failure: publicMessage(error) },
        error instanceof TurnError && error.stalled,
      );
    },
  );
};

// Returns where the message went: into the running turn ('sent') or a turn it started. onSent is
// told the message's id either way (OnSent); the re-delivery of a turn's leftovers passes none.
export const deliver = (
  { sessionId, userId, agentId, onSent }: Delivery,
  text: string,
  start: StartTurn,
  resume: boolean,
): 'sent' | 'started' => {
  const id = running.get(sessionId)?.turn.send(text) ?? null;
  if (id !== null) {
    onSent?.(id);
    return 'sent';
  }
  register({ sessionId, userId, agentId, onSent }, start, { prompt: text, resume, carried: [] });
  return 'started';
};

export interface StoppedTurn {
  // false when the turn ended on its own before the stop reached it, or failed
  cancelled: boolean;
  // the send() messages it never delivered, in the order they were sent
  undelivered: TurnResult['undelivered'];
}

/*
 * Stops the session's running turn for an interrupt and resolves once it has ended, with what it
 * left undelivered; null when no turn is running. The turn's own clean-up then leaves those
 * messages alone, so the interrupt is the only one to deliver them (startAfterStop), whether the
 * stop landed or the turn finished first. A turn that fails resolves with nothing undelivered: its
 * error event has gone out and its pending messages went with it, as for any failed turn.
 */
export const stopTurn = (sessionId: string): Promise<StoppedTurn> | null => {
  const turn = running.get(sessionId)?.turn;
  if (turn === undefined) return null;
  stopped.add(turn);
  turn.cancel();
  return turn.done.then(
    ({ cancelled, undelivered }) => ({ cancelled, undelivered }),
    () => ({ cancelled: false, undelivered: [] }),
  );
};

/*
 * Starts the turn that follows a stopTurn. The caller holds the session's order (dispatch.ts), the
 * stopped turn has left the map before stopTurn resolves (its clean-up is registered first), and
 * that clean-up starts nothing, so no turn can be running here; one that is would mean two turns
 * on one session, so it throws instead of starting a second.
 */
export const startAfterStop = (
  { sessionId, userId, agentId, onSent }: Delivery,
  prompt: TurnPrompt,
  start: StartTurn,
  carried: Array<string>,
): void => {
  if (running.has(sessionId)) {
    throw new Error(`Session ${sessionId} has a running turn after an interrupt stopped it`);
  }
  register({ sessionId, userId, agentId, onSent }, start, { prompt, resume: true, carried });
};
