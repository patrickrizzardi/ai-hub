import type { AgentReport } from '../claude/tools/contract';
import type { TurnTokens } from '../claude/usage';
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
 * Process memory, like the turns: a restart forgets waiters, dispatchers and unfinished reports.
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

const add = (a: TurnTokens, b: TurnTokens): TurnTokens => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
});

const noTokens: TurnTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const cutShort = (run: TurnEnded): boolean => run.interrupted && run.result?.cancelled === true;

const endedOf = (run: TurnEnded): Pick<AgentReport, 'ended' | 'error'> => {
  if (run.stalled) return { ended: 'stalled', error: null };
  if (run.result === null) return { ended: 'failed', error: run.failure };
  if (run.result.cancelled) {
    return { ended: run.interrupted ? 'interrupted' : 'stopped', error: null };
  }
  if (run.result.isError) {
    return {
      ended: 'failed',
      error: `the run ended with an error (${run.result.terminalReason ?? 'no reason given'})`,
    };
  }
  return { ended: 'finished', error: null };
};

// The last answer block of the run that wrote one.
const closingReply = (run: TurnEnded): string =>
  run.result?.blocks.findLast((block) => block.kind === 'answer' && block.text.trim() !== '')
    ?.text ?? '';

const reportOf = (sessionId: string, { runs, tokens }: Work, runMs: number): AgentReport | null => {
  const last = runs.at(-1);
  if (last === undefined) return null;
  return {
    sessionId,
    ...endedOf(last),
    interruptions: runs.slice(0, -1).filter(cutShort).length,
    reply: closingReply(last),
    runMs,
    tokens,
  };
};

const hand = (report: AgentReport): void => {
  const { sessionId } = report;
  const waiting = waiters.get(sessionId);
  if (waiting !== undefined && waiting.size > 0) {
    waiters.delete(sessionId);
    dispatchers.delete(sessionId);
    for (const waiter of waiting) waiter(report);
    return;
  }
  const dispatcher = dispatchers.get(sessionId);
  dispatchers.delete(sessionId);
  dispatcher?.wake(report);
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
  if (done === undefined) return;
  const report = reportOf(sessionId, done, busyMs);
  if (report !== null) hand(report);
});

// The session's latest message came from this dispatcher; its next report is owed to it.
export const reportTo = (sessionId: string, dispatcher: Dispatcher): void => {
  dispatchers.set(sessionId, dispatcher);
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
