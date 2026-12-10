import type { UUID } from 'node:crypto';
import { classifyRunError } from '../claude/runError';
import type { RunFailure } from '../claude/runError';
import { forgetSender, noteSender, takeSender } from '../claude/sessionStore';
import type { Turn, TurnResult } from '../claude/execute';
import { promptOf, textOf } from '../claude/turnInput';
import type { Message, TurnPrompt } from '../claude/turnInput';
import { coveredByAllHold, endAllHold } from './allHold';
import { heldDropped } from './heldDropped';
import { sessionIdle, sessionRunning } from './liveAgents';
import { isHeld, NO_HOLDS, placeHold, releaseHold } from './holdRules';
import type { Holder, Release } from './holdRules';
import { EMPTY_HOLD, heldCount, holdOf, holding } from './holdState';
import { forgetAllHeld, forgetHeld, persistHeld } from './heldStore';
import type { Held, Hold, NextStart } from './holdState';
import { forgetOpening, noteOpening } from './openingMessage';
import { openRun } from './runLog';
import { sessionChanged } from './holdWake';
import { forgetToolCalls } from './toolCalls';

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
 * pause, for the sessions it covers: the sessions that had a run open when a Pause all or Stop all
 * was pressed (every session of the user, for a hold restored after a restart). A covered session first reached under it
 * gets its hold then (holdOf); any other session is not held by it at all. resumeAllDeliveries
 * hands over every hold that is not also a pause of the session's own.
 *
 * A session's own pause is one or two holds, each by whoever set it (holdRules.ts): the owner's, which
 * only the owner releases, and an agent's, which that agent or a lead releases. releaseDeliveries
 * takes who releases and hands nothing over while any other hold stands, the owner-wide one included,
 * so a lead's message, dispatch or resume_agent never starts a session the owner holds.
 */

interface Running {
  turn: Turn;
  userId: number;
  agentId: number;
  // the ids of the turn's messages a sender was noted for
  noted: Set<string>;
  // the ids of the turn's messages whose words are kept for their delivery (takeWords)
  said: Set<string>;
  // what started it, which starts the next turn of the session when its messages were held
  start: StartTurn;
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
}

type EndListener = (ended: TurnEnded) => void;
type SettleListener = (sessionId: string, busyMs: number) => void | Promise<void>;

const settling = new Set<Promise<void>>();

const endListeners = new Set<EndListener>();
const settleListeners = new Set<SettleListener>();

export const onTurnEnd = (listener: EndListener): void => {
  endListeners.add(listener);
};

export const onSettled = (listener: SettleListener): void => {
  settleListeners.add(listener);
};

// The user whose count of running turns or held messages just changed (pauseAll.ts pushes it).
type CountListener = (userId: number) => void;

const countListeners = new Set<CountListener>();

export const onCountsChange = (listener: CountListener): void => {
  countListeners.add(listener);
};

const countsChanged = (userId: number): void => {
  for (const listener of countListeners) listener(userId);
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

const keep = (hold: Hold, message: Held, next: NextStart, ahead = false): string => {
  if (ahead) hold.held.unshift(message);
  else hold.held.push(message);
  // false once any held message would have started the session's first turn (restored ones too)
  hold.next = { ...next, resume: !hold.held.some((held) => held.startsFirstTurn) };
  persistHeld({ sessionId: next.owner.sessionId, userId: hold.userId }, message, ahead);
  countsChanged(hold.userId);
  return message.id;
};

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

export const runningTurn = (sessionId: string): Turn | undefined => running.get(sessionId)?.turn;

// Messages sent to the session that its agent has not read: those held for a hold, and those pushed
// into its open run that the model has not started on (what Kill would drop).
export const unreadCount = (sessionId: string): number =>
  heldCount(sessionId) + (running.get(sessionId)?.turn.pending?.() ?? 0);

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

// The ids of the user's running sessions that the owner-wide hold covers (pauseAll.ts): those a
// Pause all is still ending, as against a run that started after it for a session it does not cover.
// O(running sessions) time.
export const runningCoveredIds = (userId: number): Array<string> =>
  runningSessionIds(userId).filter((sessionId) => coveredByAllHold(sessionId, userId));

// From now on the session's messages are held on `by`'s account (see the header); nothing when they
// already are.
export const holdDeliveries = (sessionId: string, userId: number, by: Holder): void => {
  const hold = holding.get(sessionId);
  if (hold === undefined) {
    holding.set(sessionId, {
      ...EMPTY_HOLD,
      held: [],
      userId,
      flags: placeHold(NO_HOLDS, by),
    });
  } else {
    hold.flags = placeHold(hold.flags, by);
  }
  sessionChanged(sessionId);
  countsChanged(userId);
};

// The running turn's starter and owner, which the interrupt of a pause-all needs to hold what the
// stopped turn left (pauseAll.ts); undefined when no turn runs.
export const runningStarter = (
  sessionId: string,
): { start: StartTurn; owner: Owned } | undefined => {
  const entry = running.get(sessionId);
  if (entry === undefined) return undefined;
  const { start, userId, agentId } = entry;
  return { start, owner: { sessionId, userId, agentId } };
};

export const stopTurnsInFlight = (): Array<Promise<unknown>> => [
  ...settling,
  ...[...running.keys()].map(async (sessionId) => stopTurn(sessionId)),
];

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
  for (const listener of settleListeners) {
    const listening: Promise<void> = (async () => listener(sessionId, busyMs))()
      .catch((error: unknown) => console.error('A settle listener failed', error))
      .finally(() => settling.delete(listening));
    settling.add(listening);
  }
  // after the listeners, so a report they handed to a wait is already its own (waitStalled.ts)
  sessionChanged(sessionId);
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

/*
 * The text and sender of each message a turn was given as one text, by the id it has in the turn,
 * kept until the model takes it (takeWords) or the turn ends: what its messageDelivered carries, so
 * a page that did not send it shows it as it is delivered (dispatch.ts). A turn's first message
 * that carries others (an interrupt's, a resume's) is several blocks and is not kept.
 */
const words = new Map<string, { text: string; from: string | null }>();

const sayFor = (said: Set<string>, id: string, text: string, from: string | null): void => {
  words.set(id, { text, from });
  said.add(id);
};

// The words kept for the message with this id, taken: each message is delivered once.
export const takeWords = (id: string): { text: string; from: string | null } | undefined => {
  const kept = words.get(id);
  words.delete(id);
  return kept;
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
  if (id !== null) {
    noteFor(entry.noted, id, from);
    sayFor(entry.said, id, textOf(text), from);
  }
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

const register = (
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
  const openingId = crypto.randomUUID();
  const noted = new Set<string>();
  noteFor(noted, openingId, from);
  // kept before the turn starts, which may report its first message delivered at once
  const said = new Set<string>();
  const sole = soleMessage(prompt);
  if (sole !== null && carried.length === 0) sayFor(said, openingId, textOf(sole), from);
  onSent?.(openingId);
  const turn = start(prompt, resume, carried, { runId, openingId });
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
  const settle = (): void => {
    forgetOpening(sessionId, openingId);
    for (const id of said) words.delete(id);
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
      settle();
      if (!stopped.has(turn)) {
        // a turn stopped before its spawn is always cancelled: its first message goes with it
        if (result.unopened !== undefined) takeSender(result.unopened.id);
        for (const message of result.undelivered) {
          const sender = takeSender(message.id);
          if (!result.cancelled) {
            deliver(
              { sessionId, userId, agentId, from: sender, id: message.id },
              message.text,
              start,
              true,
            );
          }
        }
      }
      ended({ result, failure: null }, result.stalled);
    },
    (error: unknown) => {
      settle();
      for (const id of noted) forgetSender(id);
      // the same detail the run's error event carried
      const failure = classifyRunError({ thrown: error });
      ended({ result: null, failure }, failure.kind === 'stall');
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
    ({ cancelled, undelivered, unopened }) => ({ cancelled, undelivered, unopened }),
    () => ({ cancelled: false, undelivered: [], unopened: undefined }),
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

// What releaseDeliveries handed over: how many held messages, and whether they started a turn.
export interface Released {
  count: number;
  started: boolean;
}

// Sends a held text into the running turn under its id, noted like any message sent into it; false
// when it is a message for a new turn or the turn refused it (it has ended).
const sendHeld = (entry: Running, message: Held): boolean => {
  if (!('text' in message)) return false;
  const id = entry.turn.send(message.text, message.id);
  if (id === null) return false;
  noteFor(entry.noted, id, message.from);
  sayFor(entry.said, id, textOf(message.text), message.from);
  return true;
};

const handOver = (sessionId: string, hold: Hold): Released => {
  if (hold.next === null && hold.held.length > 0) {
    // heldRestore.ts gives a restored hold its starter before anything releases it
    throw new Error(`Session ${sessionId} holds restored messages with no way to start their turn`);
  }
  holding.delete(sessionId);
  countsChanged(hold.userId);
  const count = hold.held.length;
  if (hold.next === null || count === 0) return { count, started: false };
  const entry = running.get(sessionId);
  const left: Array<Held> = [];
  for (const message of hold.held) {
    if (entry === undefined || left.length > 0 || !sendHeld(entry, message)) left.push(message);
  }
  const handed = hold.held.map(({ id }) => id);
  const last = left.at(-1);
  if (last === undefined) {
    forgetHeld(sessionId, handed);
    return { count, started: false };
  }
  // only a turn that refused a text has ended; one that never saw the first leftover may still run
  if (entry !== undefined && left[0] !== undefined && !('text' in left[0])) {
    throw new Error(`Session ${sessionId} holds a message for a new turn while its turn runs`);
  }
  const blocks = left.flatMap((message) => {
    if ('text' in message) return [message.text];
    return typeof message.prompt === 'string' ? [message.prompt] : message.prompt;
  });
  const [only] = blocks;
  const { start, owner, resume } = hold.next;
  register({ ...owner, from: last.from }, start, {
    prompt: blocks.length === 1 && typeof only === 'string' ? only : blocks,
    resume,
    carried: left.flatMap((message) =>
      'text' in message ? [message.id] : [...message.carried, message.id],
    ),
  });
  // after the hand-over, so a start that throws leaves the messages stored for the next start
  forgetHeld(sessionId, handed);
  return { count, started: true };
};

/*
 * Releases the session's own hold `by` (holdRules.ts) and, when nothing holds it any more, hands
 * over what it held, in order, each message under the id its sender was told (see the header): into
 * the running turn while one is open, else as one new turn. While another hold stands (the owner's
 * hold on the session, or the owner-wide hold covering it) the session stays held and hands over
 * nothing (count 0), so an agent's resume_agent never reaches past the owner's hold;
 * resumeAllDeliveries ends the owner-wide one.
 * A session resumed before its turn ended held only what sendInto and holdNudge took
 * while that turn ran, each one text, since nothing can start a turn while it holds; whatever the
 * turn refuses because it ended meanwhile starts the new turn instead, behind what it took.
 * Synchronous from the lookup to the registration, like deliver.
 */
export const releaseDeliveries = (sessionId: string, by: Release): Released => {
  const hold = holding.get(sessionId);
  if (hold === undefined) return { count: 0, started: false };
  hold.flags = releaseHold(hold.flags, by);
  if (isHeld(hold.flags) || coveredByAllHold(sessionId, hold.userId)) {
    countsChanged(hold.userId);
    return { count: 0, started: false };
  }
  return handOver(sessionId, hold);
};

/*
 * Kill's side of a hold: releases the session's own hold `by` like releaseDeliveries, and drops the
 * messages it held instead of handing them over; how many were dropped. An agent's kill (killByAgent)
 * drops them only when no hold stands after it: while the owner's hold or the owner-wide hold still
 * holds the session they stay for the owner's Resume (kill_agent says so); the owner's kill drops them
 * whatever stands. An idle session that lost them is announced (heldDropped.ts).
 */
export const dropHeld = (sessionId: string, by: Release): number => {
  const hold = holding.get(sessionId);
  if (hold === undefined) return 0;
  hold.flags = releaseHold(hold.flags, by);
  const stillHeld = isHeld(hold.flags) || coveredByAllHold(sessionId, hold.userId);
  const keepsMessages = by === 'killByAgent' && stillHeld;
  const dropped = keepsMessages ? 0 : hold.held.length;
  if (!keepsMessages) {
    hold.held = [];
    hold.next = null;
    forgetAllHeld(sessionId);
  }
  if (!stillHeld) holding.delete(sessionId);
  countsChanged(hold.userId);
  if (!keepsMessages && !isBusy(sessionId)) heldDropped(sessionId);
  return dropped;
};

/*
 * Holds a message ahead of what the session holds, for a run a restart cut (heldRestore.ts): the
 * same hold register makes for an interrupt's follow-up, stored like any, with no starter yet (it
 * is given at release). False, holding nothing, when nothing holds the session.
 */
export const holdAheadAfterRestart = (
  sessionId: string,
  userId: number,
  blocks: Array<string>,
): boolean => {
  const hold = holdOf(sessionId, userId);
  if (hold === undefined) return false;
  const entry: Held = {
    id: crypto.randomUUID(),
    prompt: blocks,
    carried: [],
    from: null,
    startsFirstTurn: false,
  };
  hold.held.unshift(entry);
  persistHeld({ sessionId, userId }, entry, true);
  countsChanged(userId);
  return true;
};

/*
 * What heldRestore.ts does with the holds a restart brought back (their messages come from the
 * database, their pause flags from the session rows, restorePauses): puts a session's stored
 * messages into its hold, which stays whatever holds it, with no starter yet.
 */
export const restoreHold = (
  sessionId: string,
  userId: number,
  stored: ReadonlyArray<Held>,
): void => {
  const flags = holding.get(sessionId)?.flags ?? NO_HOLDS;
  holding.set(sessionId, { held: [...stored], next: null, userId, flags });
  countsChanged(userId);
};

// Gives a restored hold the starter of the turn that will deliver it (see handOver).
export const giveStarter = (sessionId: string, next: Omit<NextStart, 'resume'>): void => {
  const hold = holding.get(sessionId);
  if (hold === undefined) return;
  hold.next = { ...next, resume: !hold.held.some((held) => held.startsFirstTurn) };
};

// Forgets a restored hold in memory whose messages cannot be delivered (its agent or project is
// gone); its stored messages stay, so nothing is lost, and a restart tries again.
export const forgetRestoredHold = (sessionId: string): void => {
  const hold = holding.get(sessionId);
  if (hold === undefined) return;
  holding.delete(sessionId);
  countsChanged(hold.userId);
};

/*
 * Ends the user's owner-wide hold and the owner's own holds on their sessions (Resume all), and hands
 * over, in the order each was first held, what every session it freed held (see releaseDeliveries); a
 * session an agent holds stays held. O(held sessions) time.
 */
export const resumeAllDeliveries = (userId: number): Array<{ sessionId: string } & Released> => {
  endAllHold(userId);
  const released: Array<{ sessionId: string } & Released> = [];
  for (const [sessionId, hold] of [...holding]) {
    if (hold.userId !== userId) continue;
    hold.flags = releaseHold(hold.flags, 'ownerWide');
    if (isHeld(hold.flags)) continue;
    released.push({ sessionId, ...handOver(sessionId, hold) });
  }
  return released;
};

/*
 * Ends the user's owner-wide hold and drops everything their sessions held (Kill all); how many
 * messages were dropped. Every hold on their sessions ends with it, an agent's included.
 */
export const dropAllHeld = (userId: number): number => {
  endAllHold(userId);
  let dropped = 0;
  for (const [sessionId, hold] of [...holding]) {
    if (hold.userId === userId) dropped += dropHeld(sessionId, 'killByOwner');
  }
  return dropped;
};
