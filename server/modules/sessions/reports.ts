import Session from '../../database/models/Session';
import type Task from '../../database/models/Task';
import { heldCards } from '../board/watches';
import type { SessionMode } from '../../../shared/validation/Session';
import type { FlowMessage } from '../../../shared/validation/Socket';
import type { AgentReport } from '../claude/tools/contract';
import type { TurnTokens } from '../claude/usage';
import { publishFlow } from '../library/rowUpdated';
import { endingOf, joinReplies, repliesOf } from './runLog';
import { heldCount, isBusy, isPaused, onSettled, onTurnEnd } from './turns';
import { onHeldDropped } from './heldDropped';
import type { TurnEnded } from './turns';

/*
 * What a dispatched session did, reported to whoever is owed it exactly once (the hub tools,
 * claude/tools/). The hub measures it itself from the turns it ran (turns.ts): every run since the
 * session was last settled adds up into one report, made when the session settles, that is when its
 * last run has ended and no message for it is still being handed over. A session that settled
 * without running anything since its last report owes nothing. A settle after a hold cut the last
 * run short (holdInterrupt.ts), its carry-on message held, makes no report and clears nothing: the
 * runs stay counted, and the one report comes when the session finishes after its release; a kill
 * that drops what it held forgets them instead (onHeldDropped).
 *
 * The report goes to one place, in this order:
 *  1. every wait_for_agents or kill_agent call waiting on the session (awaitReport) takes it;
 *  2. otherwise the session's dispatcher, the one that sent it its latest message through the
 *     dispatch tool (reportTo), gets it as a hub message (sessions/hubMessage.ts), which the
 *     dispatcher's ops deliver, unless the session holds a task board card (accepted by it and
 *     still inProgress, board/watches.ts heldCards): the dispatcher watches that card and is woken
 *     by its status changes instead (boardWake.ts), and stays the session's dispatcher, so the
 *     first settle after the card has left inProgress reports to it as before;
 *  3. otherwise, for a session no agent dispatched, it is dropped: the user watches it live.
 * A wait that took it clears the dispatcher, so it is never also sent as a hub message.
 * A wait on a session below the caller's own delegates (observeReport) only observes: it is shown
 * the report as the settle hands it on, and takes nothing, so the session's own dispatcher is
 * still owed it exactly as if nobody had waited.
 *
 * A dispatcher is also not sent the report when a watch already woke it, during the runs since the
 * session last settled, for a status change of a card the session held (noteWatchWake, from
 * boardWake.ts): it has heard how the card went, so the report would be a second wake-up for the
 * same news. The report is spent as if sent, and the dispatcher cleared. Waits take it regardless.
 * Both sparings (the held card's and the watch's) apply only to a run that finished and was not a
 * stop, an interrupt or a pause, and the watch's only when the wake-up was confirmed sent (its send
 * resolved) into the very session the report would go to (the Dispatcher's `to`, which is not the
 * session's parent after a hand-over). A failed run, a stopped worker holding a card and a paused
 * one report as before.
 *
 * Every settle that made a report also tells the onSettledHolding listeners which cards the session
 * holds as it settles, none included (boardWake.ts's end-of-task gate), whoever took the report,
 * and how it settled: stopped (its last run cancelled or interrupted), paused, or normal.
 * The cards are read after the settle, so the dispatcher is the one the session had when it settled
 * and is cleared only if no new message replaced it meanwhile; when the read fails the dispatcher
 * is sent the report, so a report is never lost to the board. A report spared for a held card is
 * handed to the listeners too, and the gate sends it after all when its ask or its block fails.
 *
 * A report handed to a wait, a stop or the dispatcher is one flow (shared/validation/Socket.ts)
 * from the session up to the session that dispatched it, the only session that can address it
 * (hubOps.ts), sent to the owner's clients once per report whichever of those took it. Every other
 * message between two sessions is one flow of what `message`, which hubOps.ts sends through
 * messageFlow once the hub has taken it: a dispatch or a consult once dispatch.ts accepted it, a
 * question once it is opened, an answer once it is recorded. How it is then delivered (in a wait,
 * into a running run, as a new run) sends no further flow.
 *
 * A report also carries the hub's note on the session's context (contextOf, contract.ts
 * ReportContext) when it is at or over the context nudge setting after the last run, and says when
 * that run was answering the hub's context nudge. The nudge goes once per session; the note goes on
 * every report above the setting, to every path that hands a report over, so the dispatcher can
 * choose between continuing the session and dispatching a fresh agent.
 *
 * A report says whether its session's last run was a back brief, a run in brief mode
 * (shared/validation/Session.ts), noted when each run starts (noteRunMode), so the dispatcher is
 * told it waits for approval rather than that the work is done.
 *
 * Process memory, like the turns: a restart forgets waiters, dispatchers and unfinished reports. The
 * dispatcher of a session whose run the restart cut is set again from the database, so the report
 * of the run that follows is delivered once (restartResume.ts restoreCutDispatchers); a waiter is
 * not, its wait ended with the run that made it, and the report then reaches its dispatcher as a
 * hub message.
 * How each run ended and its closing reply are also stored with the run (runLog.ts), which is
 * where a later recovery of an undelivered report would read them from.
 */

interface Work {
  runs: Array<TurnEnded>;
  tokens: TurnTokens;
}

const work = new Map<string, Work>();

// When each session last streamed anything, for agent_status; dropped when it settles.
const lastActive = new Map<string, Date>();

type Waiter = (report: AgentReport) => void;
const waiters = new Map<string, Set<Waiter>>();
// Listeners that see a report without taking it (observeReport): the report still goes where it was
// owed.
const observers = new Map<string, Set<Waiter>>();

export interface Dispatcher {
  // the session the report is delivered into, when it is one; absent for one that delivers nowhere
  to?: string;
  // delivers the report into the dispatcher's own session; never throws. It may answer with a
  // promise of the send, which rejects when the send failed: the report is then still owed (owed)
  wake: (report: AgentReport) => void | Promise<void>;
}

const dispatchers = new Map<string, Dispatcher>();

// The sessions handed off to a successor (handOff.ts), each with it: a report of one of them, made
// when its last run settles after the hand-off, says so in place of its reply.
const handedOff = new Map<string, string>();

// The sessions whose latest run started in brief mode.
const briefing = new Set<string>();

const add = (a: TurnTokens, b: TurnTokens): TurnTokens => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
});

const noTokens: TurnTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const cutShort = (run: TurnEnded): boolean => run.interrupted && run.result?.cancelled === true;

// The hub's note on the session's context after its last run (contract.ts ReportContext): null when
// the context nudge setting was off for that run, the run left no reading, or the context is under
// the setting and no context nudge reached the model. Read from the last run alone: its reading is
// the session's context now, and its nudge is the one its reply answers.
const contextOf = (last: TurnEnded): AgentReport['context'] => {
  const { result } = last;
  if (result === null || result.contextUsed === null || result.contextNudgeTokens === 0) {
    return null;
  }
  if (result.contextUsed < result.contextNudgeTokens && !result.contextNudged) return null;
  return { tokens: result.contextUsed, window: result.contextMax, nudged: result.contextNudged };
};

// The report of the session's runs since it last settled: how the last one ended, and the replies
// of every run in order (joinReplies), since a follow-up that reached the session as a run ended
// starts another before the session settles and the dispatcher is told once.
const reportOf = (sessionId: string, { runs, tokens }: Work, runMs: number): AgentReport | null => {
  const last = runs.at(-1);
  if (last === undefined) return null;
  const { outcome, error, errorKind } = endingOf(last);
  const reply = joinReplies(runs.flatMap(repliesOf));
  return {
    sessionId,
    ended: outcome,
    error,
    errorKind,
    interruptions: runs.slice(0, -1).filter(cutShort).length,
    reply,
    runMs,
    tokens,
    backBrief: briefing.has(sessionId),
    context: contextOf(last),
  };
};

// One message between two of the user's sessions that is not a report (see the header).
export const messageFlow = (
  userId: number,
  fromSessionId: string,
  toSessionId: string,
  line: FlowMessage['line'],
): void => {
  publishFlow(userId, { type: 'flow', fromSessionId, toSessionId, line, what: 'message' });
};

// What a report is as a flow: a consultant's answer is a message like its question; any other
// report is a failure when its run did not finish, else a back brief or a debrief.
const reportFlow = (report: AgentReport, mode: SessionMode): FlowMessage['what'] => {
  if (mode === 'consult') return 'message';
  if (report.ended !== 'finished') return 'failure';
  return report.backBrief ? 'backBrief' : 'debrief';
};

// Tells the owner's clients the report went up to the session's dispatcher. Read after the hand
// over, never awaited by it: a flow that fails is logged and the report is delivered all the same.
const publishReportFlow = async (report: AgentReport): Promise<void> => {
  const session = await Session.findByPk(report.sessionId, {
    attributes: ['userId', 'parentSessionId', 'mode'],
  });
  if (session === null) return;
  const { userId, parentSessionId, mode } = session;
  if (userId === null || parentSessionId === null) return;
  publishFlow(userId, {
    type: 'flow',
    fromSessionId: report.sessionId,
    toSessionId: parentSessionId,
    line: mode === 'consult' ? 'consult' : 'delegate',
    what: reportFlow(report, mode),
  });
};

const flowOf = (report: AgentReport): void => {
  publishReportFlow(report).catch((error: unknown) => {
    console.error(`Publishing the report flow of session ${report.sessionId} failed`, error);
  });
};

export type SettledHow = 'normal' | 'stopped' | 'paused';

// `spared` is set when the settle's report is held back because the session holds a card: calling
// it sends that report to the dispatcher after all (once), for a listener whose wait for the card to
// move on failed.
type HoldingListener = (
  sessionId: string,
  cards: ReadonlyArray<Task>,
  how: SettledHow,
  spared: (() => void) | null,
) => void;

const holdingListeners = new Set<HoldingListener>();

export const onSettledHolding = (listener: HoldingListener): void => {
  holdingListeners.add(listener);
};

// Per session, the sessions each watch wake-up for a card it held was confirmed sent to (the send
// resolved), noted at the commit of the change during its runs and settled by the next settle.
type Woken = ReadonlySet<string>;

const watchWakes = new Map<string, Array<Promise<Woken>>>();

export const noteWatchWake = (heldBy: string, woken: Promise<Woken>): void => {
  // a change made while the session is idle (the gate's own block) is no part of a run's report
  if (!isBusy(heldBy)) return;
  watchWakes.set(heldBy, [...(watchWakes.get(heldBy) ?? []), woken]);
};

// Whether a watch wake-up since the last settle was confirmed sent into this dispatcher's session.
const wokenByWatch = async (
  wakes: ReadonlyArray<Promise<Woken>>,
  dispatcher: Dispatcher | undefined,
): Promise<boolean> => {
  const to = dispatcher?.to;
  if (to === undefined) return false;
  const woken = await Promise.all(wakes.map(async (wake) => wake.catch(() => new Set<string>())));
  return woken.some((sessions) => sessions.has(to));
};

// Shows the report to every observer of the session, which keep nothing from it.
const showToObservers = (report: AgentReport): void => {
  const watching = observers.get(report.sessionId);
  if (watching === undefined) return;
  observers.delete(report.sessionId);
  for (const observer of watching) observer(report);
};

// Hands the report to every wait on the session; false when nobody waits.
const handToWaiters = (report: AgentReport): boolean => {
  const { sessionId } = report;
  const waiting = waiters.get(sessionId);
  if (waiting === undefined || waiting.size === 0) return false;
  waiters.delete(sessionId);
  dispatchers.delete(sessionId);
  for (const waiter of waiting) waiter(report);
  flowOf(report);
  return true;
};

// The report of a session whose wake-up send failed, by session: the dispatcher's next wait on the
// session takes it (takeOwedReport). The latest settle's only, and dropped when a later wake-up
// of the session goes out.
const owed = new Map<string, AgentReport>();

// Whether the session has a report its dispatcher was never given.
export const hasOwedReport = (sessionId: string): boolean => owed.has(sessionId);

// The report owed for the session, given once; null when none.
export const takeOwedReport = (sessionId: string): AgentReport | null => {
  const report = owed.get(sessionId) ?? null;
  owed.delete(sessionId);
  return report;
};

// Sends the report to the dispatcher. The entry is dropped at once, as the send may bind the session
// to a dispatcher again; a send that fails puts it back (unless the session has a newer one) and
// keeps the report owed, and the flow is published only for a send that worked.
const wakeDispatcher = (report: AgentReport, dispatcher: Dispatcher | undefined): void => {
  if (dispatcher === undefined) return;
  const { sessionId } = report;
  if (dispatchers.get(sessionId) === dispatcher) dispatchers.delete(sessionId);
  owed.delete(sessionId);
  const sent = dispatcher.wake(report);
  if (sent === undefined) {
    flowOf(report);
    return;
  }
  sent.then(
    () => {
      flowOf(report);
    },
    () => {
      if (!dispatchers.has(sessionId)) dispatchers.set(sessionId, dispatcher);
      owed.set(sessionId, report);
    },
  );
};

// The report spent without a wake-up: the dispatcher heard through its watch.
const spend = (report: AgentReport, dispatcher: Dispatcher | undefined): void => {
  if (dispatcher !== undefined && dispatchers.get(report.sessionId) === dispatcher) {
    dispatchers.delete(report.sessionId);
  }
};

interface Settling {
  dispatcher: Dispatcher | undefined;
  how: SettledHow;
  wakes: ReadonlyArray<Promise<Woken>>;
}

// Past the waits: the cards the session holds, and the watch wake-ups since its last settle, decide
// whether its dispatcher is sent the report.
const handOn = async (report: AgentReport, { dispatcher, how, wakes }: Settling): Promise<void> => {
  const held = await heldCards(report.sessionId).catch((error: unknown) => {
    console.error(`Reading the cards session ${report.sessionId} holds failed`, error);
    return null;
  });
  if (held === null) {
    wakeDispatcher(report, dispatcher);
    return;
  }
  // Sparing needs a run that finished on its own. A failed run, a stop, an interrupt or a pause
  // reports, so a card held by a dead session never sits unheard.
  const sparable = how === 'normal' && report.ended === 'finished';
  let restored = false;
  const spared =
    sparable && held.length > 0
      ? (): void => {
          if (restored) return;
          restored = true;
          wakeDispatcher(report, dispatcher);
        }
      : null;
  for (const listener of holdingListeners) {
    try {
      listener(report.sessionId, held, how, spared);
    } catch (error) {
      console.error(`A settle listener failed for session ${report.sessionId}`, error);
    }
  }
  if (spared !== null) return;
  if (sparable && (await wokenByWatch(wakes, dispatcher))) spend(report, dispatcher);
  else wakeDispatcher(report, dispatcher);
};

const howSettled = (report: AgentReport): SettledHow => {
  if (report.ended === 'stopped' || report.ended === 'interrupted') return 'stopped';
  return isPaused(report.sessionId) ? 'paused' : 'normal';
};

const hand = (given: AgentReport): void => {
  const successor = handedOff.get(given.sessionId);
  const report =
    successor === undefined ? given : { ...given, reply: `handed off to ${successor}` };
  // this settle's report supersedes one owed from an earlier settle, whichever way it is given
  // (a wake-up, a wait, a kill, or spent through a watch), so a later wait never gets the old one
  owed.delete(report.sessionId);
  // the dispatcher as the session settled; a wait that takes the report clears it
  const dispatcher = dispatchers.get(report.sessionId);
  const wakes = watchWakes.get(report.sessionId) ?? [];
  watchWakes.delete(report.sessionId);
  showToObservers(report);
  const waited = handToWaiters(report);
  handOn(report, {
    dispatcher: waited ? undefined : dispatcher,
    how: howSettled(report),
    wakes,
  }).catch((error: unknown) => {
    console.error(`Handing on the report of session ${report.sessionId} failed`, error);
  });
};

onTurnEnd((ended) => {
  const so = work.get(ended.sessionId) ?? { runs: [], tokens: noTokens };
  work.set(ended.sessionId, {
    runs: [...so.runs, ended],
    tokens: add(so.tokens, ended.result?.tokens ?? noTokens),
  });
});

onSettled((sessionId, busyMs) => {
  const done = work.get(sessionId);
  // A hold (Pause, Stop, Pause all) cut the last run short and registered the carry-on message into
  // the hold: the session is not done, its next run is the rest of this work. Nothing is reported
  // or cleared; the report of the run that follows on resume counts the cut run as an interruption.
  const last = done?.runs.at(-1);
  if (last !== undefined && cutShort(last) && heldCount(sessionId) > 0) return;
  work.delete(sessionId);
  lastActive.delete(sessionId);
  const report = done === undefined ? null : reportOf(sessionId, done, busyMs);
  briefing.delete(sessionId);
  if (report === null) watchWakes.delete(sessionId);
  else hand(report);
});

// A kill dropped what the idle session held, so the run a hold cut short is never continued: its work
// is forgotten without a report (a killed session reports to nobody), or the next run's report would
// count the cut run's tokens and interruption as its own.
onHeldDropped((sessionId) => {
  work.delete(sessionId);
  lastActive.delete(sessionId);
  briefing.delete(sessionId);
  watchWakes.delete(sessionId);
});

// The session's latest message came from this dispatcher; its next report is owed to it.
export const reportTo = (sessionId: string, dispatcher: Dispatcher): void => {
  dispatchers.set(sessionId, dispatcher);
};

// The dispatcher the session's next report is owed to; undefined when it has none.
export const dispatcherOf = (sessionId: string): Dispatcher | undefined =>
  dispatchers.get(sessionId);

// The session was handed off to this successor: its last report says so (see handedOff).
export const markHandedOff = (sessionId: string, successorId: string): void => {
  handedOff.set(sessionId, successorId);
};

// The session a hand-off chain from this one ends at: itself when it was never handed off.
export const liveEndOf = (sessionId: string): string => {
  let live = sessionId;
  for (let next = handedOff.get(live); next !== undefined; next = handedOff.get(live)) live = next;
  return live;
};

// A run of the session is starting in this mode; every run notes its own.
export const noteRunMode = (sessionId: string, mode: SessionMode): void => {
  if (mode === 'brief') briefing.add(sessionId);
  else briefing.delete(sessionId);
};

export const noteActivity = (sessionId: string): void => {
  lastActive.set(sessionId, new Date());
};

export const lastActivity = (sessionId: string): Date | undefined => lastActive.get(sessionId);

export interface ReportWaiter {
  report: Promise<AgentReport>;
  // the report once it has been handed to this waiter, before `report`'s callbacks have run
  taken: () => AgentReport | null;
  // withdraws the waiter; its report then goes on to the dispatcher as if nobody had waited
  cancel: () => void;
}

// Registers one listener for the session's next report in `registry`; the listener is dropped by
// the handing over, or by cancel.
const listenForReport = (registry: Map<string, Set<Waiter>>, sessionId: string): ReportWaiter => {
  const { promise, resolve } = Promise.withResolvers<AgentReport>();
  let taken: AgentReport | null = null;
  const take: Waiter = (report) => {
    taken = report;
    resolve(report);
  };
  const waiting = registry.get(sessionId) ?? new Set<Waiter>();
  registry.set(sessionId, waiting);
  waiting.add(take);
  return {
    report: promise,
    taken: () => taken,
    cancel: () => {
      waiting.delete(take);
      if (waiting.size === 0 && registry.get(sessionId) === waiting) registry.delete(sessionId);
    },
  };
};

/*
 * Waits for the session's next report. Registered synchronously, so a caller that checked the
 * session is busy and then calls this cannot miss a settle in between. A caller giving up checks
 * taken() before cancel(): a report handed over in the same tick is the caller's, and nobody else
 * will be sent it.
 */
export const awaitReport = (sessionId: string): ReportWaiter => listenForReport(waiters, sessionId);

/*
 * Like awaitReport, but takes nothing: the report is also given to whoever it was owed to (the
 * session's waits, else its dispatcher). For a caller that may see how a session below it ended
 * without being that session's dispatcher. taken() says the report was seen.
 */
export const observeReport = (sessionId: string): ReportWaiter =>
  listenForReport(observers, sessionId);
