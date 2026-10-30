import Session from '../../database/models/Session';
import type { SessionMode } from '../../../shared/validation/Session';
import type { FlowMessage } from '../../../shared/validation/Socket';
import type { AgentReport } from '../claude/tools/contract';
import type { TurnTokens } from '../claude/usage';
import { publishFlow } from '../library/rowUpdated';
import { endingOf } from './runLog';
import { onSettled, onTurnEnd } from './turns';
import type { TurnEnded } from './turns';

/*
 * What a dispatched session did, reported to whoever is owed it exactly once (the hub tools,
 * claude/tools/). The hub measures it itself from the turns it ran (turns.ts): every run since the
 * session was last settled adds up into one report, made when the session settles, that is when its
 * last run has ended and no message for it is still being handed over. A session that settled
 * without running anything since its last report owes nothing.
 *
 * The report goes to one place, in this order:
 *  1. every wait_for_agents or stop_agent call waiting on the session (awaitReport) takes it;
 *  2. otherwise the session's dispatcher, the one that sent it its latest message through the
 *     dispatch tool (reportTo), gets it as a hub message (sessions/hubMessage.ts), which the
 *     dispatcher's ops deliver;
 *  3. otherwise, for a session no agent dispatched, it is dropped: the user watches it live.
 * A wait that took it clears the dispatcher, so it is never also sent as a hub message.
 *
 * A report handed to a wait, a stop or the dispatcher is one flow (shared/validation/Socket.ts)
 * from the session up to the session that dispatched it, the only session that can address it
 * (hubOps.ts), sent to the owner's clients once per report whichever of those took it. Every other
 * message between two sessions is one flow of what `message`, which hubOps.ts sends through
 * messageFlow once the hub has taken it: a dispatch or a consult once dispatch.ts accepted it, a
 * question once it is opened, an answer once it is recorded. How it is then delivered (in a wait,
 * into a running run, as a new run) sends no further flow.
 *
 * A report says whether its session's last run was a back brief, a run in brief mode
 * (shared/validation/Session.ts), noted when each run starts (noteRunMode), so the dispatcher is
 * told it waits for approval rather than that the work is done.
 *
 * Process memory, like the turns: a restart forgets waiters, dispatchers and unfinished reports.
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

export interface Dispatcher {
  // delivers the report into the dispatcher's own session; never throws
  wake: (report: AgentReport) => void;
}

const dispatchers = new Map<string, Dispatcher>();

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

// The report of the session's runs since it last settled: how the last one ended, its reply.
const reportOf = (sessionId: string, { runs, tokens }: Work, runMs: number): AgentReport | null => {
  const last = runs.at(-1);
  if (last === undefined) return null;
  const { outcome, error, reply } = endingOf(last);
  return {
    sessionId,
    ended: outcome,
    error,
    interruptions: runs.slice(0, -1).filter(cutShort).length,
    reply,
    runMs,
    tokens,
    backBrief: briefing.has(sessionId),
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

const hand = (report: AgentReport): void => {
  const { sessionId } = report;
  const waiting = waiters.get(sessionId);
  if (waiting !== undefined && waiting.size > 0) {
    waiters.delete(sessionId);
    dispatchers.delete(sessionId);
    for (const waiter of waiting) waiter(report);
    flowOf(report);
    return;
  }
  const dispatcher = dispatchers.get(sessionId);
  dispatchers.delete(sessionId);
  if (dispatcher === undefined) return;
  dispatcher.wake(report);
  flowOf(report);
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
  work.delete(sessionId);
  lastActive.delete(sessionId);
  const report = done === undefined ? null : reportOf(sessionId, done, busyMs);
  briefing.delete(sessionId);
  if (report !== null) hand(report);
});

// The session's latest message came from this dispatcher; its next report is owed to it.
export const reportTo = (sessionId: string, dispatcher: Dispatcher): void => {
  dispatchers.set(sessionId, dispatcher);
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

/*
 * Waits for the session's next report. Registered synchronously, so a caller that checked the
 * session is busy and then calls this cannot miss a settle in between. A caller giving up checks
 * taken() before cancel(): a report handed over in the same tick is the caller's, and nobody else
 * will be sent it.
 */
export const awaitReport = (sessionId: string): ReportWaiter => {
  const { promise, resolve } = Promise.withResolvers<AgentReport>();
  let taken: AgentReport | null = null;
  const take: Waiter = (report) => {
    taken = report;
    resolve(report);
  };
  const waiting = waiters.get(sessionId) ?? new Set<Waiter>();
  waiters.set(sessionId, waiting);
  waiting.add(take);
  return {
    report: promise,
    taken: () => taken,
    cancel: () => {
      waiting.delete(take);
      if (waiting.size === 0 && waiters.get(sessionId) === waiting) waiters.delete(sessionId);
    },
  };
};
