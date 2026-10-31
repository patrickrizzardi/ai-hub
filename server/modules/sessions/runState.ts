import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { RunOutcome } from '../../../shared/validation/Run';
import type { SessionPause, SessionState } from '../../../shared/validation/Session';
import { runningTurn } from './turns';

/*
 * What a session is doing and how its runs went, for the session views (sessions.ts): read from
 * the runs table (runLog.ts) plus what only this process knows, whether a run is blocked waiting.
 *
 * A session is running when this process holds a run of it (turns.ts), and waiting when that run is
 * blocked in a call that waits on something outside it. Whether the run's row is on record does not
 * decide it: the row is written in the background (runLog.ts), after the turn has been accepted, so
 * a state read in that gap must already say running, and so must one whose row failed to write. An
 * open row this process does not hold would be one a failed close left behind: shown idle, not
 * running, since nothing is running it. After a restart the start-up close has ended every open
 * row and no wait has survived, so the state read here is true from the first request.
 *
 * Why a run waits is kept by reason, so a reason added later (a question to the user, a brief
 * awaiting approval) is one more name here and the state stays `waiting`. The record is process
 * memory, like the waits themselves.
 */

// agents: wait_for_agents; answer: ask_agent, waiting for the dispatcher's answer
export type WaitReason = 'agents' | 'answer';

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

// A session's runs, summed up from the runs table.
export interface RunActivity {
  state: SessionState;
  lastOutcome: RunOutcome | null;
  lastRunAt: Date | null;
  runCount: number;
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

const stateOf = (sessionId: string): SessionState => {
  if (runningTurn(sessionId) === undefined) return 'idle';
  return isWaiting(sessionId) ? 'waiting' : 'running';
};

// The activity of each of these sessions, in one query over their runs (the sessionId, id index).
export const runActivity = async (sessionIds: Array<string>): Promise<Map<string, RunActivity>> => {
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
      return [
        sessionId,
        {
          state: stateOf(sessionId),
          lastOutcome: row.lastOutcome,
          lastRunAt: row.openSince ?? row.lastEndedAt,
          runCount: row.runCount,
        },
      ];
    }),
  );
};
