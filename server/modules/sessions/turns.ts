import type { UUID } from 'node:crypto';
import { classifyRunError } from '../claude/runError';
import type { RunFailure } from '../claude/runError';
import { forgetSender, noteSender, takeSender } from '../claude/sessionStore';
import type { Turn, TurnResult } from '../claude/execute';
import { promptOf, textOf, uuidOf } from '../claude/turnInput';
import type { Message, TurnPrompt } from '../claude/turnInput';
import { keep } from './heldKeep';
import { sessionIdle, sessionRunning } from './liveAgents';
import { holdOf } from './holdState';
import type { Held } from './holdState';
import { forgetOpening, noteOpening } from './openingMessage';
import { openRun } from './runLog';
import { markBusy, settleIfIdle, settlingNow } from './sessionBusy';
import { forgetToolCalls } from './toolCalls';
import { countsChanged } from './turnCounts';
import { running } from './turnRegistry';
import type { Running } from './turnRegistry';
import { sayFor, words } from './turnWords';

/*
 * The turns running in this process, by session id: at most one per session. A message for a
 * session whose turn is still running is folded into it (Turn.send); otherwise it starts a new
 * turn. Process memory, so a restart forgets them; the turns themselves die with the process too.
 * A session whose run the restart cut starts a new run at start unless it is held (restartResume.ts).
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
 * A message another session sent carries that session's id (`from`), which is noted under the id
 * the message gets in its turn (claude/sessionStore.ts noteSender), so the row the CLI stores for
 * it records its sender. A message re-delivered after its turn ended keeps its sender under its new
 * id; one dropped with a cancelled turn has its note taken with it; an interrupt takes the notes of
 * the messages it carries (dispatch.ts); a turn that failed forgets all of its notes, since its
 * process will store nothing more.
 *
 * The message a turn starts with is also kept in openingMessage.ts until the turn ends, since the
 * CLI stores it only as the turn ends and the planning tools quote it during the turn.
 *
 * Every turn started here is also recorded in the runs table (runLog.ts): its row is opened when
 * the turn starts and closed when the turn ends, under the run id the turn is started with, so
 * what this map holds in memory is also on record after a restart.
 *
 * A paused session (pause.ts, holdDeliveries) takes nothing new: the two places every message for a
 * session passes, sendInto (into its running turn) and register (starting a turn), hold the message
 * instead, and so does holdNudge, the one way a running turn pushes a hub message into itself.
 * That covers the owner's sends and interrupts, a dispatcher's messages, the reports and questions
 * the hub sends up (hubOps.ts), and a turn's undelivered leftovers. The turn already running is
 * left alone, its tool calls and waits included, and when it ends the session holds. A held message
 * gets its id here, when it is accepted, and the sender is told that id (OnSent) as for any message;
 * a leftover keeps the id it was sent with. releaseDeliveries hands everything held over, in order,
 * each message under its id: into the running turn through send(), when the session is resumed
 * before its turn ended, or else as the blocks of one new turn's first message, every held id
 * carried (reported delivered when it starts) under a new opening id. That message has one sender
 * row, the last held message's, as an interrupt's has. Held messages are kept in the database as
 * well (heldStore.ts, written when a message is held and deleted when it is handed over or
 * dropped), so a restart keeps them with the pause (migration 43): heldRestore.ts puts them back,
 * each hold gets the starter of its turn when it is released, and a message is lost only if the
 * process dies in the milliseconds between holding it and its insert. The turns die with the
 * process, so a run cut by a restart before the hold ended it holds nothing (heldRestore.ts queues the
 * carry-on for a held session; a session that is not held starts it at once, restartResume.ts).
 *
 * The owner-wide hold (allHold.ts, pauseAll.ts) holds the same way, beside a session's own
 * pause, for every session of the user. A session first reached under it gets its hold then
 * (holdOf), so an idle session's next run waits too. resumeAllDeliveries
 * hands over every hold that is not also a pause of the session's own.
 *
 * A session's own pause is one or two holds, each by whoever set it (holdRules.ts): the owner's, which
 * only the owner releases, and an agent's, which that agent or a lead releases. releaseDeliveries
 * takes who releases and hands nothing over while any other hold stands, the owner-wide one included,
 * so a lead's message, dispatch or resume_agent never starts a session the owner holds.
 */
// Turns an interrupt has stopped: their undelivered messages are the interrupt's, not deliver's.
const stopped = new WeakSet<Turn>();

const stoppedAfterCancel = new WeakSet<Turn>();
const cancelAsked = new WeakSet<Turn>();

const cancelWasAsked = (turn: Turn): boolean =>
  cancelAsked.has(turn) || turn.cancelAsked?.() === true;

const noteCancels = (turn: Turn): Turn => {
  const { cancel } = turn;
  turn.cancel = (): void => {
    cancelAsked.add(turn);
    cancel();
  };
  return turn;
};

const sentAfterCancel = new WeakMap<Turn, Set<string>>();

const noteSentAfterCancel = (turn: Turn, id: string): void => {
  if (!cancelWasAsked(turn)) return;
  const ids = sentAfterCancel.get(turn) ?? new Set<string>();
  ids.add(id);
  sentAfterCancel.set(turn, ids);
};

const stoppedAfterCancelled = (turn: Turn, cancelled: boolean): boolean =>
  stoppedAfterCancel.has(turn) && cancelled;

const interruptCarries = (turn: Turn, cancelled: boolean, id: string): boolean =>
  stopped.has(turn) &&
  (!stoppedAfterCancelled(turn, cancelled) || sentAfterCancel.get(turn)?.has(id) === true);
// A session, the user it belongs to and its agent: who a turn is counted against (runningCount) and
// which agent it makes live (liveAgents.ts).
export interface Owned {
  sessionId: string;
  userId: number;
  agentId: number;
}

// One turn's end. result is null when the turn failed, with the kind and the reason safe to show.
export interface TurnEnded {
  sessionId: string;
  userId: number;
  result: TurnResult | null;
  failure: RunFailure | null;
  // stopped by an interrupt (stopTurn) rather than by a plain cancel
  interrupted: boolean;
  // stopped by the hub's stall watchdog (claude/runWatch.ts), whether it wound down or was killed
  stalled: boolean;
  failedUndeliveredIds: Array<string>;
}

type EndListener = (ended: TurnEnded) => void;

const endListeners = new Set<EndListener>();
export const onTurnEnd = (listener: EndListener): void => {
  endListeners.add(listener);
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

// Who a message is for, who is told its id, and the session that sent it (absent or null for the
// owner's or the hub's own). id: the id a turn's leftover was sent with, which it keeps when it is
// held; any other message gets its id where it goes.
export interface Delivery extends Owned {
  onSent?: OnSent | undefined;
  from?: string | null | undefined;
  id?: string | undefined;
  // held ahead of what the session already holds, not behind it: what a stopped turn left is older
  // than anything held while it was being stopped (pauseAll.ts)
  ahead?: boolean | undefined;
}

// What the pause code and the bar ask of the holds (holdState.ts).
export {
  heldByOwner,
  heldByOwnPause,
  heldByPauseAll,
  heldCount,
  heldCountOf,
  heldSessionIds,
  holdFlagsOf,
  isPaused,
} from './holdState';
export type { OwnPaused } from './holdState';

export const stopTurnsInFlight = (): Array<Promise<unknown>> => [
  ...settlingNow(),
  ...[...running.keys()].map(async (sessionId) => stopTurn(sessionId)),
];

// The first message of a turn, how the turn is resumed, and the ids it carries (StartTurn).
interface Opening {
  prompt: TurnPrompt;
  resume: boolean;
  carried: Array<string>;
}

// The one message a prompt is, when it is one: a text, or a message with images (a list of one).
const soleMessage = (prompt: TurnPrompt): Message | null => {
  if (typeof prompt === 'string') return prompt;
  const [only] = prompt;
  return prompt.length === 1 && only !== undefined && typeof only !== 'string' ? only : null;
};

const noteFor = (noted: Set<string>, id: string, from: string | null): void => {
  if (from === null) return;
  noteSender(id, from);
  noted.add(id);
};

const foldedIn = (entry: Running, id: string, text: Message, from: string | null): void => {
  noteFor(entry.noted, id, from);
  sayFor(entry.said, id, textOf(text), from);
  noteSentAfterCancel(entry.turn, id);
};

/*
 * Folds a message into the session's running turn and returns the id send() gave it, its sender
 * noted under that id; null when no turn is running or the running one has ended (nothing sent).
 * A paused session's running turn takes nothing: the message is held and its id returned.
 */
export const sendInto = (sessionId: string, text: Message, from: string | null): string | null => {
  const entry = running.get(sessionId);
  if (entry === undefined) return null;
  const hold = holdOf(sessionId, entry.userId);
  if (hold !== undefined) {
    const { userId, agentId, start } = entry;
    return keep(
      hold,
      { id: crypto.randomUUID(), text, from, startsFirstTurn: false },
      { start, owner: { sessionId, userId, agentId }, resume: true },
    );
  }
  const id = entry.turn.send(text);
  if (id !== null) foldedIn(entry, id, text, from);
  return id;
};

/*
 * Asked by a running turn before it pushes a nudge into itself (claude/execute.ts): true when the
 * session is paused and the nudge is held like any message, so the turn pushes nothing.
 */
export const holdNudge = (sessionId: string, text: string): boolean => {
  const entry = running.get(sessionId);
  const hold = entry === undefined ? undefined : holdOf(sessionId, entry.userId);
  if (entry === undefined || hold === undefined) return false;
  const { userId, agentId, start } = entry;
  keep(
    hold,
    { id: crypto.randomUUID(), text, from: null, startsFirstTurn: false },
    { start, owner: { sessionId, userId, agentId }, resume: true },
  );
  return true;
};

export const register = (
  { sessionId, userId, agentId, onSent, from = null, id: kept, ahead }: Delivery,
  start: StartTurn,
  { prompt, resume, carried }: Opening,
): void => {
  const hold = holdOf(sessionId, userId);
  if (hold !== undefined) {
    // kept before onSent is called: a hub message has no onSent, and is held all the same
    const heldId = keep(
      hold,
      { id: kept ?? crypto.randomUUID(), prompt, carried, from, startsFirstTurn: !resume },
      { start, owner: { sessionId, userId, agentId }, resume },
      ahead,
    );
    onSent?.(heldId);
    return;
  }
  const runId = crypto.randomUUID();
  const openingId = kept === undefined ? crypto.randomUUID() : uuidOf(kept);
  const noted = new Set<string>();
  noteFor(noted, openingId, from);
  // kept before the turn starts, which may report its first message delivered at once
  const said = new Set<string>();
  const sole = soleMessage(prompt);
  if (sole !== null && carried.length === 0) sayFor(said, openingId, textOf(sole), from);
  for (const id of carried) if (words.has(id)) said.add(id);
  onSent?.(openingId);
  const turn = noteCancels(start(prompt, resume, carried, { runId, openingId }));
  running.set(sessionId, { turn, userId, agentId, noted, said, start });
  countsChanged(userId);
  noteOpening(sessionId, {
    id: openingId,
    blocks: (typeof prompt === 'string' ? [prompt] : prompt).map(textOf),
    from,
  });
  sessionRunning({ sessionId, userId, agentId });
  markBusy(sessionId);
  const record = openRun({ runId, sessionId, userId });
  const settle = (carries: (id: string) => boolean = () => false): void => {
    forgetOpening(sessionId, openingId);
    for (const id of said) if (!carries(id)) words.delete(id);
    if (running.get(sessionId)?.turn === turn) {
      forgetToolCalls(sessionId);
      running.delete(sessionId);
      sessionIdle({ sessionId, userId, agentId });
      countsChanged(userId);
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
      const carries = (id: string): boolean => interruptCarries(turn, result.cancelled, id);
      settle(carries);
      // a turn stopped before its spawn is always cancelled: its first message goes with it
      if (result.unopened !== undefined && !carries(result.unopened.id)) {
        takeSender(result.unopened.id);
      }
      for (const message of result.undelivered) {
        if (carries(message.id)) continue;
        const sender = takeSender(message.id);
        if (!result.cancelled || sentAfterCancel.get(turn)?.has(message.id) === true) {
          deliver(
            { sessionId, userId, agentId, from: sender, id: message.id },
            message.text,
            start,
            true,
          );
        }
      }
      ended({ result, failure: null, failedUndeliveredIds: [] }, result.stalled);
    },
    (error: unknown) => {
      const failedUndeliveredIds = [...said].filter((id) => words.has(id));
      settle();
      for (const id of noted) forgetSender(id);
      // the same detail the run's error event carried
      const failure = classifyRunError({ thrown: error });
      ended({ result: null, failure, failedUndeliveredIds }, failure.kind === 'stall');
    },
  );
};

// Returns where the message went: into the running turn ('sent') or a turn it started. onSent is
// told the message's id either way (OnSent); the re-delivery of a turn's leftovers passes none.
export const deliver = (
  delivery: Delivery,
  text: Message,
  start: StartTurn,
  resume: boolean,
): 'sent' | 'started' => {
  const id = sendInto(delivery.sessionId, text, delivery.from ?? null);
  if (id !== null) {
    delivery.onSent?.(id);
    return 'sent';
  }
  register(delivery, start, { prompt: promptOf(text), resume, carried: [] });
  return 'started';
};

export interface StoppedTurn {
  // false when the turn ended on its own before the stop reached it, or failed
  cancelled: boolean;
  // the send() messages it never delivered, in the order they were sent
  undelivered: TurnResult['undelivered'];
  // its first message, when the stop came before its agent was spawned (claude/stopBeforeSpawn.ts):
  // the model never saw the turn, so nothing of it was cut short
  unopened: TurnResult['unopened'];
  unopenedDropped: boolean;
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
  if (!stopped.has(turn) && cancelWasAsked(turn)) stoppedAfterCancel.add(turn);
  stopped.add(turn);
  turn.cancel();
  return turn.done.then(
    ({ cancelled, undelivered, unopened }) => ({
      cancelled,
      undelivered: undelivered.filter(({ id }) => interruptCarries(turn, cancelled, id)),
      unopened,
      unopenedDropped: unopened !== undefined && !interruptCarries(turn, cancelled, unopened.id),
    }),
    () => ({ cancelled: false, undelivered: [], unopened: undefined, unopenedDropped: false }),
  );
};

/*
 * Starts the turn that follows a stopTurn. The caller holds the session's order (dispatch.ts), the
 * stopped turn has left the map before stopTurn resolves (its clean-up is registered first), and
 * that clean-up starts nothing, so no turn can be running here; one that is would mean two turns
 * on one session, so it throws instead of starting a second.
 */
export const startAfterStop = (
  delivery: Delivery,
  prompt: TurnPrompt,
  start: StartTurn,
  carried: Array<string>,
): void => {
  if (running.has(delivery.sessionId)) {
    throw new Error(
      `Session ${delivery.sessionId} has a running turn after an interrupt stopped it`,
    );
  }
  register(delivery, start, { prompt, resume: true, carried });
};

export const sayHeld = (message: Held): void => {
  if ('text' in message) {
    words.set(message.id, { text: textOf(message.text), from: message.from });
    return;
  }
  const sole = soleMessage(message.prompt);
  if (sole !== null && message.carried.length === 0) {
    words.set(message.id, { text: textOf(sole), from: message.from });
  }
};

// Sends a held text into the running turn under its id, noted like any message sent into it; false
// when it is a message for a new turn or the turn refused it (it has ended).
export const sendHeld = (entry: Running, message: Held): boolean => {
  if (!('text' in message)) return false;
  const id = entry.turn.send(message.text, message.id);
  if (id === null) return false;
  foldedIn(entry, id, message.text, message.from);
  return true;
};

export { onCountsChange } from './turnCounts';
export {
  runningCount,
  runningSessionIds,
  runningStarter,
  runningTurn,
  unreadCount,
} from './turnRegistry';
export { busyFor, holdSession, isBusy, onSettled } from './sessionBusy';
export { takeWords } from './turnWords';
export {
  dropAllHeld,
  dropHeld,
  forgetRestoredHold,
  giveStarter,
  holdAheadAfterRestart,
  holdDeliveries,
  restoreHold,
} from './heldOps';
