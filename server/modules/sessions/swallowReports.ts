import { awaitReport } from './reports';

/*
 * Takes the reports of the given sessions so they go nowhere: a session whose run is stopped or
 * killed under a lead's tool call, or by the owner's Kill, must not wake its dispatcher with a
 * result (reports.ts: a report goes first to every call waiting on the session). Registered
 * synchronously, with nothing awaited before the stop, so no report of those runs is ever sent on.
 * `release` gives the waiters back once the runs have ended; a session that settled with nothing to
 * report would otherwise keep swallowing its next one. O(ids) time and memory.
 */
export const swallowReports = (sessionIds: ReadonlyArray<string>): { release: () => void } => {
  const waiters = sessionIds.map((sessionId) => awaitReport(sessionId));
  return {
    release: () => {
      for (const waiter of waiters) waiter.cancel();
    },
  };
};
