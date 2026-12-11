import { HubToolError } from '../claude/tools/contract';
import type { AgentReport, HubOps, KillOutcome } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { controllable } from './hubOps';
import { timeOrAbort } from './timeOrAbort';
import type { HubContext } from './hubOps';
import { dropHoldOf } from './pause';
import { awaitReport } from './reports';
import type { ReportWaiter } from './reports';
import { sessionsBelow } from './sessions';
import { endQueuedVerifiersOf } from './verifierQueue';
import { atToolBoundary, hasToolCall } from './toolCalls';
import { runningTurn } from './turns';

/*
 * Kill: the user's own cancel (dispatch.ts cancelTurn) aimed at a session and at every session below
 * it, at any depth, with the reports taken here, not sent as hub messages, and with every hold the
 * killer may release cleared and what it held dropped (pause.ts dropHoldOf), and with the verifier launches
 * of the sessions killed that were still waiting for a place ended (verifierQueue.ts). kill_agent
 * (claude/tools/killAgent.ts) is that aimed at a session the caller may address (hubOps.ts
 * controllable: also a hub verifier session of a card the caller leads), and clears the agent's holds only; the owner's Kill (controls.ts) clears both.
 *
 * A session below is stopped because a stopped dispatcher is woken by the result of anything it
 * dispatched (reports.ts), so stopping only the session left its agents working, and the first of
 * them to finish started the stopped session again from nothing. Every running turn in the branch
 * has its report waiter registered before any cancel is sent, with nothing awaited in between, so no
 * stopped session's result is ever sent on to a dispatcher; the session's own is the call's answer,
 * and the sessions below it are listed. An idle session is left as it is, but the sessions below it
 * are still stopped.
 *
 * A message still being handed over when the stop comes (its relevance pick running) is not
 * stopped, exactly as for the user's cancel; its run starts after.
 */

// A run being killed: its turn, and the waiter that takes its report so it is not sent on.
interface Stopping {
  sessionId: string;
  turn: NonNullable<ReturnType<typeof runningTurn>>;
  waiter: ReportWaiter;
}

// The report of a stopped run, or null when it had not ended by the time the call has to answer
// (the hub's wait limit, or the caller's own cancel). Only the session the stop was aimed at gives
// up its waiter then, so its report reaches the caller as a hub message; a session below it keeps
// its waiter until its run settles, which swallows the report, since the one it would be sent to
// is stopped too and would be woken by it.
const endOfStopped = async (
  { waiter }: Stopping,
  aimedAt: boolean,
  waitMs: number,
  signal: AbortSignal | undefined,
): Promise<AgentReport | null> => {
  const ended = new AbortController();
  const report = await Promise.race([
    waiter.report.then((taken) => {
      ended.abort();
      return taken;
    }),
    timeOrAbort(waitMs, ended.signal, signal).then(() => null),
  ]);
  const taken = report ?? waiter.taken();
  if (taken === null && aimedAt) waiter.cancel();
  return taken;
};

/*
 * Kills the given sessions for the owner (see the header): the report waiters are registered for
 * every running one before any cancel is sent, nothing awaited between, then each turn is cancelled
 * and the owner's and agents' holds on each session end with what they held dropped. The waiters are
 * given back as each run ends. Never waits for a run to end. O(ids) time.
 */
export const killForOwner = async (userId: number, sessionIds: Array<string>): Promise<void> => {
  const killing: Array<Stopping> = [];
  for (const sessionId of sessionIds) {
    const turn = runningTurn(sessionId);
    if (turn !== undefined) killing.push({ sessionId, turn, waiter: awaitReport(sessionId) });
  }
  for (const { turn, waiter } of killing) {
    const giveBack = (): void => waiter.cancel();
    turn.done.then(giveBack, giveBack);
    turn.cancel();
  }
  await Promise.all(
    sessionIds.map(async (sessionId) => dropHoldOf(userId, sessionId, 'killByOwner')),
  );
  await endQueuedVerifiersOf(userId, sessionIds);
};

/*
 * Kills the session once its running tool call ends (its output kept), or when its turn ends first;
 * at once when no tool call is open: the owner's "let this finish" for Kill. A failed kill is
 * logged, since nobody awaits it.
 */
export const killAtToolBoundary = (userId: number, sessionId: string): void => {
  const kill = (): void => {
    killForOwner(userId, [sessionId]).catch((error: unknown) => {
      console.error(`Killing session ${sessionId} at its tool boundary failed`, error);
    });
  };
  if (!hasToolCall(sessionId)) {
    kill();
    return;
  }
  atToolBoundary(sessionId, kill, { atEnd: true });
};

// kill_agent, bound to the calling session like the rest of its hub ops.
export const killOps = (
  caller: Pick<HubContext, 'userId' | 'sessionId' | 'agentId'>,
  { waitMs }: HubToolLimits,
): Pick<HubOps, 'kill'> => ({
  kill: async (sessionId, signal): Promise<KillOutcome> => {
    const id = sessionId.toLowerCase();
    if ((await controllable(caller, id)) === null) throw new HubToolError('No such session');
    const branch = [id, ...(await sessionsBelow(caller.userId, id))];
    const stopping: Array<Stopping> = [];
    for (const target of branch) {
      const turn = runningTurn(target);
      if (turn !== undefined) {
        stopping.push({ sessionId: target, turn, waiter: awaitReport(target) });
      }
    }
    for (const { turn } of stopping) turn.cancel();
    // the agent's holds on the branch end with what they held; the owner's, if any, stand
    await Promise.all(
      branch.map(async (target) => dropHoldOf(caller.userId, target, 'killByAgent')),
    );
    await endQueuedVerifiersOf(caller.userId, branch);
    const ends = await Promise.all(
      stopping.map(async (run) => ({
        sessionId: run.sessionId,
        report: await endOfStopped(run, run.sessionId === id, waitMs, signal),
      })),
    );
    const below = ends
      .filter((end) => end.sessionId !== id)
      .map((end) => ({ sessionId: end.sessionId, ended: end.report !== null }));
    const own = ends.find((end) => end.sessionId === id);
    if (own === undefined) return { sessionId: id, state: 'notRunning', below };
    if (own.report === null) return { sessionId: id, state: 'stopping', below };
    return { sessionId: id, state: 'stopped', report: own.report, below };
  },
});
