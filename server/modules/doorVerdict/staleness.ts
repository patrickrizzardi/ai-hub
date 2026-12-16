import type { ListedPull } from '../pullList/githubPulls';
import type { FinishedDriveEnd, StoredVerdictState } from './store';

/*
 * Whether the stored verdict of an open pull request still says what GitHub would now, decided from
 * what the sweep's one list call already holds, so a current pull request costs no more requests.
 * A verdict is stale when:
 *  - none is stored for the pull request's current head;
 *  - the base branch it was judged against is not the pull request's now (or it recorded none: a
 *    row stored before verdicts recorded one);
 *  - the labels it read differ from the pull request's now (a label can be a door);
 *  - CI had not settled when it was read: a workflow run was still going, a check was pending (a
 *    check app or commit status has no workflow run) or failed (a re-run on the same head can pass), or, within
 *    CI_REGISTERING_WINDOW_MS of the read, no check had registered yet (a push's checks appear a
 *    few seconds after it; an older read with none is a repository without CI, left alone);
 *  - it carries no CI reading (a row stored before verdicts recorded one);
 *  - it waits for a drive (noProof naming an undriven entry) and a drive finished at this head
 *    after it was computed.
 */

export const CI_REGISTERING_WINDOW_MS = 15 * 60_000;

const sameLabels = (stored: ReadonlyArray<string>, listed: ReadonlyArray<string>): boolean => {
  const storedSorted = stored.toSorted();
  const listedSorted = listed.toSorted();
  return (
    storedSorted.length === listedSorted.length &&
    storedSorted.every((label, index) => label === listedSorted[index])
  );
};

export const verdictIsStale = (
  pull: Pick<ListedPull, 'headSha' | 'baseRef' | 'labels'>,
  stored: ReadonlyArray<StoredVerdictState>,
  now: Date,
  driveEnds: ReadonlyArray<FinishedDriveEnd>,
): boolean => {
  const current = stored.find((row) => row.headSha === pull.headSha);
  if (current === undefined) return true;
  if (current.baseRef !== pull.baseRef) return true;
  if (!sameLabels(current.labels, pull.labels)) return true;
  if (current.ci === null) return true;
  if (
    current.waitsForDrive &&
    driveEnds.some(
      (end) => pull.headSha.startsWith(end.prHeadSha) && end.endedAt > current.computedAt,
    )
  ) {
    return true;
  }
  if (current.ci.running > 0) return true;
  if (current.ci.checks.some((check) => check.verdict === 'pending' || check.verdict === 'fail')) {
    return true;
  }
  return (
    current.ci.checks.length === 0 &&
    now.getTime() - current.computedAt.getTime() < CI_REGISTERING_WINDOW_MS
  );
};
