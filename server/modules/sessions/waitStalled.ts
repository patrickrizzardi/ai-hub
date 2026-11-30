import { coveredByAllHold } from './allHold';
import { holdingParty } from './holdRules';
import { heldNow, holdFlagsOf } from './holdState';
import { onSessionChange } from './holdWake';
import { isBusy } from './turns';

/*
 * When a wait_for_agents can no longer be answered by anything it waits on. A session cannot report
 * when it is held (paused or stopped, by the owner, a lead, a cascade or Pause all: it runs nothing
 * until resumed, and the run a hold cuts short reports nothing, reports.ts), or when it is not busy
 * (killed, or idle with its result already given: no run, and none being handed a message). A busy
 * session that is not held has a run or a queued message that starts without anyone's release, so it
 * can still report. Any depth of the tree works the same: each wait judges only the sessions it
 * waits on, and a lead whose wait ended ends its own step, which reports upward in its turn.
 */

// The session cannot report now; the user's id is the one the hold state is kept under.
export const cannotReport = (sessionId: string, userId: number): boolean =>
  !isBusy(sessionId) || heldNow(sessionId, userId);

// Who holds the session, as the answer says it: the owner (his own hold or Pause all) or a lead; null
// when no hold stands.
export const holderOf = (sessionId: string, userId: number): 'owner' | 'lead' | null => {
  const party = holdingParty(holdFlagsOf(sessionId), coveredByAllHold(sessionId, userId));
  if (party === null) return null;
  return party === 'owner' ? 'owner' : 'lead';
};

/*
 * A signal that aborts once every session in `outstanding()` cannot report (and at least one is
 * outstanding): at once when that is so now, else when a hold or the end of a run changes one of the
 * sessions (holdWake.ts), or when `recheck` is called after a report was handed over. `outstanding`
 * lists the sessions of `ids` whose report this wait has not been given. `stop` withdraws the
 * listeners; call it on every way out of the wait. O(ids) time per check.
 */
export const stalledSignal = (
  userId: number,
  ids: ReadonlyArray<string>,
  outstanding: () => Array<string>,
): { signal: AbortSignal; recheck: () => void; stop: () => void } => {
  const stalled = new AbortController();
  const recheck = (): void => {
    if (stalled.signal.aborted) return;
    const open = outstanding();
    if (open.length > 0 && open.every((sessionId) => cannotReport(sessionId, userId))) {
      stalled.abort();
    }
  };
  const withdrawals = ids.map((sessionId) => onSessionChange(sessionId, recheck));
  recheck();
  return {
    signal: stalled.signal,
    recheck,
    stop: () => {
      for (const withdraw of withdrawals) withdraw();
    },
  };
};
