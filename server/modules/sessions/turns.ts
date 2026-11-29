import type { UUID } from 'node:crypto';
import { classifyRunError } from '../claude/runError';
import type { RunFailure } from '../claude/runError';
import { forgetSender, noteSender, takeSender } from '../claude/sessionStore';
import type { Turn, TurnResult } from '../claude/execute';
import { promptOf, textOf } from '../claude/turnInput';
import type { Message, TurnPrompt } from '../claude/turnInput';
import { coveredByAllHold, endAllHold } from './allHold';
import { sessionIdle, sessionRunning } from './liveAgents';
import { holdingParty, isHeld, NO_HOLDS, placeHold, releaseHold } from './holdRules';
import type { HoldFlags, Holder, Release } from './holdRules';
import { forgetOpening, noteOpening } from './openingMessage';
import { openRun } from './runLog';
import { forgetToolCalls } from './toolCalls';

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
 * row, the last held message's, as an interrupt's has. Held messages are process memory like the
 * turns: a restart drops them, while the pause itself is stored (migration 43).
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
type SettleListener = (sessionId: string, busyMs: number) => void;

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

/*
 * One message held for a paused session, under the id its sender was told and with who sent it:
 * one text taken while the session's turn ran (sendInto, holdNudge), which can still go into that
 * turn, or a message that would have started a turn (register), with its blocks (an interrupt's has
 * several) and the earlier ids it carries.
 */
type Held =
  | { id: UUID; text: Message; from: string | null }
  | { id: string; prompt: TurnPrompt; carried: Array<string>; from: string | null };

// How the turn that delivers held messages is started: the latest starter seen for the session,
// its owner, and resume false only when a held message would have started its very first turn.
interface NextStart {
  start: StartTurn;
  owner: Owned;
  resume: boolean;
}

// A paused session's hold: what it holds, in order, and how to start the turn that delivers it
// (null until it holds something).
interface Hold {
  held: Array<Held>;
  next: NextStart | null;
  userId: number;
  // the holds set on this session itself (pause.ts), each by whoever set it (holdRules.ts). Neither
  // set means the hold exists only because the owner-wide hold covers the session (allHold.ts); such a
  // hold is made when a message first has to be held, and ends with the owner-wide hold
  flags: HoldFlags;
}

const holding = new Map<string, Hold>();

// The hold a message for this session goes into: its own, or, while the owner-wide hold covers it,
// one made now, so a covered session first reached under the hold is held too; none when nothing
// holds it.
const holdOf = (sessionId: string, userId: number): Hold | undefined => {
  const existing = holding.get(sessionId);
  if (existing !== undefined || !coveredByAllHold(sessionId, userId)) return existing;
  const made: Hold = { held: [], next: null, userId, flags: NO_HOLDS };
  holding.set(sessionId, made);
  return made;
};

const keep = (hold: Hold, message: Held, next: NextStart, ahead = false): string => {
  if (ahead) hold.held.unshift(message);
  else hold.held.push(message);
  hold.next = { ...next, resume: (hold.next?.resume ?? true) && next.resume };
  countsChanged(hold.userId);
  return message.id;
};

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

// How many messages the paused session holds; 0 for a session that is not paused.
export const heldCount = (sessionId: string): number => holding.get(sessionId)?.held.length ?? 0;

// Paused on its own (pause.ts), by either holder; the owner-wide hold (pausedAll) is not counted.
export const isPaused = (sessionId: string): boolean => {
  const hold = holding.get(sessionId);
  return hold !== undefined && isHeld(hold.flags);
};

// Whether the owner holds the session: his own hold on it, or the owner-wide hold when it covers it. A
// hold only an agent set is not the owner's (holdRules.ts).
export const heldByOwner = (sessionId: string): boolean => {
  const hold = holding.get(sessionId);
  return (
    hold !== undefined &&
    holdingParty(hold.flags, coveredByAllHold(sessionId, hold.userId)) === 'owner'
  );
};

// The session's own holds as they stand (holdRules.ts); none for a session not paused on its own.
export const holdFlagsOf = (sessionId: string): HoldFlags =>
  holding.get(sessionId)?.flags ?? NO_HOLDS;

// How many messages the user's sessions hold in all, whichever pause holds them.
export const heldCountOf = (userId: number): number => {
  let total = 0;
  for (const hold of holding.values()) if (hold.userId === userId) total += hold.held.length;
  return total;
};

// The user's sessions held only by the owner-wide hold (not also paused on their own), each with how
// many messages it holds, in the order they were first held (pauseAll.ts). O(held sessions) time.
export const heldByPauseAll = (userId: number): Array<{ sessionId: string; waiting: number }> => {
  const held: Array<{ sessionId: string; waiting: number }> = [];
  for (const [sessionId, hold] of holding) {
    if (hold.userId === userId && !isHeld(hold.flags)) {
      held.push({ sessionId, waiting: hold.held.length });
    }
  }
  return held;
};

// A session paused on its own, with how many messages it holds and by whom (holdRules.ts).
export interface OwnPaused extends HoldFlags {
  sessionId: string;
  waiting: number;
}

// The user's sessions paused on their own (pause.ts), the owner-wide hold aside, each with how many
// messages it holds. O(held sessions) time.
export const heldByOwnPause = (userId: number): Array<OwnPaused> => {
  const held: Array<OwnPaused> = [];
  for (const [sessionId, hold] of holding) {
    if (hold.userId === userId && isHeld(hold.flags)) {
      held.push({ sessionId, waiting: hold.held.length, ...hold.flags });
    }
  }
  return held;
};

// The ids of the user's sessions that hold something: a hold of their own or at least one message
// held for the owner-wide hold (controlsPreview.ts). O(held sessions) time.
export const heldSessionIds = (userId: number): Array<string> => {
  const ids: Array<string> = [];
  for (const [sessionId, hold] of holding) {
    if (hold.userId === userId && (isHeld(hold.flags) || hold.held.length > 0)) ids.push(sessionId);
  }
  return ids;
};

// From now on the session's messages are held on `by`'s account (see the header); nothing when they
// already are.
export const holdDeliveries = (sessionId: string, userId: number, by: Holder): void => {
  const hold = holding.get(sessionId);
  if (hold === undefined) {
    holding.set(sessionId, { held: [], next: null, userId, flags: placeHold(NO_HOLDS, by) });
  } else {
    hold.flags = placeHold(hold.flags, by);
  }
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
      { id: crypto.randomUUID(), text, from },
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
    { id: crypto.randomUUID(), text, from: null },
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
      { id: kept ?? crypto.randomUUID(), prompt, carried, from },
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
  holding.delete(sessionId);
  countsChanged(hold.userId);
  const count = hold.held.length;
  if (hold.next === null || count === 0) return { count, started: false };
  const entry = running.get(sessionId);
  const left: Array<Held> = [];
  for (const message of hold.held) {
    if (entry === undefined || left.length > 0 || !sendHeld(entry, message)) left.push(message);
  }
  const last = left.at(-1);
  if (last === undefined) return { count, started: false };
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
 * Kill's side of a hold: releases the session's own hold `by` like releaseDeliveries, and drops every
 * message it held instead of handing them over; how many were dropped. An agent's kill (killByAgent)
 * drops them only when no hold stands after it: while the owner's hold on the session, or the
 * owner-wide hold covering it, still holds the session, its messages stay held for the owner's Resume,
 * as kill_agent says. The owner's own kill drops them whatever stands. The session's hold ends when
 * nothing else holds it, the owner-wide hold aside, which keeps holding what comes next for a session
 * it covers.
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
  }
  if (!stillHeld) holding.delete(sessionId);
  countsChanged(hold.userId);
  return dropped;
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
