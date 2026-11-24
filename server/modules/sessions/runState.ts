import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type Session from '../../database/models/Session';
import type { SessionHold } from '../../../shared/validation/AgentControls';
import type { RunOutcome } from '../../../shared/validation/Run';
import type { SessionPause, SessionState } from '../../../shared/validation/Session';
import { hasUnclosedRun, hasUnrecordedRun, opensLanded } from './runLog';

/*
 * What a session is doing and how its runs went, for the session views (sessions.ts): read from
 * the runs table (runLog.ts) plus what only this process knows, whether a run is blocked waiting.
 *
 * A view is one consistent reading, which the clients rely on (shared/validation/Session.ts):
 * while a run is open its state is running or waiting and its runCount includes that run, and the
 * first view to read idle after a run ends carries that run's outcome, lastRunAt and runCount.
 * The state comes from this process's memory and the rest from the runs table, and the two are
 * written at different moments, so three things make them agree:
 *  - a session counts as running until its run's close has landed in the table (runLog.ts
 *    hasUnclosedRun), which is later than the turn leaving memory (turns.ts);
 *  - the state is read before the rows are, and the rows only once every open still being written
 *    has landed (opensLanded), so a run the state says is going is counted and the rows are never
 *    older than the state beside them;
 *  - a session that memory still counts as running, but whose rows show no open run, has had its
 *    close land in the instant before memory knew, so it reads idle with that outcome: the rows are
 *    right then. A run whose open failed has no row to show it, so it reads as memory says
 *    (hasUnrecordedRun).
 * An open row this process does not hold would be one a failed close left behind: shown idle, not
 * running, since nothing is running it. After a restart the start-up close has ended every open row
 * and no wait has survived, so the state read here is true from the first request.
 *
 * Why a run waits is kept by reason, so a reason added later (a question to the user, a brief
 * awaiting approval) is one more name here and the state stays `waiting`. The record is process
 * memory, like the waits themselves.
 */

// agents: wait_for_agents; answer: ask_agent, waiting for the dispatcher's answer; checks:
// wait_for_checks, waiting for a pull request's CI (hubGit.ts); owner: ask_user_question, waiting
// for the owner's answer (ownerQuestions.ts)
export type WaitReason = 'agents' | 'answer' | 'checks' | 'owner';

// Per session, how many calls of each reason are waiting right now.
const waits = new Map<string, Map<WaitReason, number>>();

/*
 * Marks the session's run as waiting for this reason until the returned function is called; that
 * function ends this one wait, once. Overlapping waits of one session are each counted.
 */
export const markWaiting = (sessionId: string, reason: WaitReason): (() => void) => {
  const reasons = waits.get(sessionId) ?? new Map<WaitReason, number>();
  waits.set(sessionId, reasons);
  reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const left = (reasons.get(reason) ?? 1) - 1;
    if (left === 0) reasons.delete(reason);
    else reasons.set(reason, left);
    if (reasons.size === 0 && waits.get(sessionId) === reasons) waits.delete(sessionId);
  };
};

const isWaiting = (sessionId: string): boolean => waits.has(sessionId);

// What this process knows of a session right now, with no read of the runs table: a turn is running
// or it is not; running turns that wait are waiting (controlsPreview.ts).
export const liveStateOf = (sessionId: string, turnRuns: boolean): SessionState => {
  if (!turnRuns) return 'idle';
  return isWaiting(sessionId) ? 'waiting' : 'running';
};

export const isWaitingFor = (sessionId: string, reason: WaitReason): boolean =>
  waits.get(sessionId)?.has(reason) === true;

// A session's runs, summed up from the runs table.
export interface RunActivity {
  state: SessionState;
  lastOutcome: RunOutcome | null;
  lastRunAt: Date | null;
  runCount: number;
  // the open run is blocked on a question to the owner (ask_user_question)
  askingOwner: boolean;
}

interface ActivityRow {
  sessionId: string;
  runCount: number;
  openSince: Date | null;
  lastOutcome: RunOutcome | null;
  lastEndedAt: Date | null;
}

const NO_RUNS: ActivityRow = {
  sessionId: '',
  runCount: 0,
  openSince: null,
  lastOutcome: null,
  lastEndedAt: null,
};

/*
 * A session's pause as its view reads it (shared/validation/Session.ts): its stored flag, and whether
 * a run of it is open (state running or waiting), so a run that closes while it is paused turns it
 * from pausing to paused with nothing in between.
 */
export const pauseOf = (paused: boolean, runOpen: boolean): SessionPause => {
  if (!paused) return 'none';
  return runOpen ? 'pausing' : 'paused';
};

// The holds a session row carries (shared/validation/AgentControls.ts SessionHold); null while
// nothing holds it, and for a retired session, which has no pause (migration 126).
export const holdOf = (
  session: Pick<
    Session,
    'paused' | 'retired' | 'ownerHold' | 'agentHold' | 'pausedByAgentId' | 'holdStopped'
  >,
): SessionHold | null =>
  session.paused && !session.retired
    ? {
        owner: session.ownerHold,
        agentHold: session.agentHold,
        agentId: session.pausedByAgentId,
        stopped: session.holdStopped,
      }
    : null;

const stateOf = (sessionId: string): SessionState => {
  if (!hasUnclosedRun(sessionId)) return 'idle';
  return isWaiting(sessionId) ? 'waiting' : 'running';
};

// The activity of each of these sessions, in one query over their runs (the sessionId, id index).
export const runActivity = async (sessionIds: Array<string>): Promise<Map<string, RunActivity>> => {
  // the state first, then the rows (see the header)
  const states = new Map(sessionIds.map((sessionId) => [sessionId, stateOf(sessionId)]));
  const askingOwner = new Set(sessionIds.filter((sessionId) => isWaitingFor(sessionId, 'owner')));
  await opensLanded(sessionIds);
  const rows =
    sessionIds.length === 0
      ? []
      : await sequelize.query<ActivityRow>(
          `SELECT "sessionId",
             count(*)::int AS "runCount",
             max("startedAt") FILTER (WHERE "endedAt" IS NULL) AS "openSince",
             (array_agg("outcome" ORDER BY "id" DESC) FILTER (WHERE "endedAt" IS NOT NULL))[1]
               AS "lastOutcome",
             max("endedAt") AS "lastEndedAt"
           FROM "runs" WHERE "sessionId" IN (:sessionIds)
           GROUP BY "sessionId"`,
          { replacements: { sessionIds }, type: QueryTypes.SELECT },
        );
  const bySession = new Map(rows.map((row) => [row.sessionId, row]));
  return new Map(
    sessionIds.map((sessionId) => {
      const row = bySession.get(sessionId) ?? NO_RUNS;
      const held = states.get(sessionId) ?? 'idle';
      const state = row.openSince === null && !hasUnrecordedRun(sessionId) ? 'idle' : held;
      return [
        sessionId,
        {
          state,
          lastOutcome: row.lastOutcome,
          lastRunAt: row.openSince ?? row.lastEndedAt,
          runCount: row.runCount,
          // read with the state, so a row never reads idle and asking at once
          askingOwner: state === 'waiting' && askingOwner.has(sessionId),
        },
      ];
    }),
  );
};
