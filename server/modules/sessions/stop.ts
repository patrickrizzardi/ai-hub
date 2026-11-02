import { HubToolError } from '../claude/tools/contract';
import type { AgentReport, HubOps, StopOutcome } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { mayAddress, timeOrAbort } from './hubOps';
import type { HubContext } from './hubOps';
import { awaitReport } from './reports';
import type { ReportWaiter } from './reports';
import { sessionsBelow } from './sessions';
import { runningTurn } from './turns';

/*
 * stop_agent (claude/tools/stopAgent.ts): the user's own cancel (dispatch.ts cancelTurn) aimed at a
 * session the caller may address (hubOps.ts mayAddress) and at every session below it, at any depth,
 * with the reports taken here, not sent as hub messages.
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

// A run being stopped: its turn, and the waiter that takes its report so it is not sent on.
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

// stop_agent, bound to the calling session like the rest of its hub ops.
export const stopOps = (
  caller: Pick<HubContext, 'userId' | 'sessionId' | 'agentId'>,
  { waitMs }: HubToolLimits,
): Pick<HubOps, 'stop'> => ({
  stop: async (sessionId, signal): Promise<StopOutcome> => {
    const id = sessionId.toLowerCase();
    if (!(await mayAddress(caller, id))) throw new HubToolError('No such session');
    const stopping: Array<Stopping> = [];
    for (const target of [id, ...(await sessionsBelow(caller.userId, id))]) {
      const turn = runningTurn(target);
      if (turn !== undefined) {
        stopping.push({ sessionId: target, turn, waiter: awaitReport(target) });
      }
    }
    for (const { turn } of stopping) turn.cancel();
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
