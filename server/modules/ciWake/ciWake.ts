import { GithubError } from '../github/client';
import type { ListedPull } from '../pullList/githubPulls';
import { sendHubMessage } from '../sessions/dispatch';
import { liveEndStored } from '../sessions/handedOff';
import { boundary } from '../sessions/hubGitContext';
import type { Fence } from '../sessions/hubGitContext';
import { snapshotOf } from '../sessions/hubGitCi';
import type { Snapshot } from '../sessions/hubGitCi';
import type { GitProject } from '../worktrees/project';
import { markWokenAtHead, openersOfPulls } from './store';

type FailedCheck = Snapshot['checks'][number];

export const failedChecksOfFinishedRun = (snapshot: Snapshot): Array<FailedCheck> => {
  const finished =
    snapshot.checks.length > 0 &&
    snapshot.running === 0 &&
    snapshot.checks.every((check) => check.verdict !== 'pending');
  return finished ? snapshot.checks.filter((check) => check.verdict === 'fail') : [];
};

const SHORT_SHA_LENGTH = 7;

export const redCiMessage = (
  pull: { number: number; headSha: string },
  failed: ReadonlyArray<FailedCheck>,
  fence: Fence,
  note: () => string | null,
): string => {
  const lines = failed.map(
    (check) =>
      `  ${fence(check.name)}${check.jobId === null ? '' : ` (jobId ${check.jobId})`}${check.why === '' ? '' : `: ${fence(check.why)}`}`,
  );
  return [
    `The checks on pull request #${pull.number} (head ${pull.headSha.slice(0, SHORT_SHA_LENGTH)}, full sha ${pull.headSha}) have finished and ${failed.length} failed. You opened this pull request, so the hub wakes you; nobody else was told. Failed:`,
    ...lines,
    'Read each failing Actions job with ci_logs and its jobId, fix the root cause of the failure (do not rerun it for a pass, and do not disable, skip or loosen the check), push, and wait for the checks again.',
    note() ?? '',
  ]
    .filter((line) => line !== '')
    .join('\n');
};

const stopsUser = (error: unknown): boolean =>
  error instanceof GithubError && (error.kind === 'rateLimited' || error.kind === 'auth');

const lastProblems = new Map<string, string>();

const noteProblem = (key: string, problem: string | null): void => {
  if (problem === null) {
    lastProblems.delete(key);
  } else if (lastProblems.get(key) !== problem) {
    lastProblems.set(key, problem);
    console.warn(problem);
  }
};

export const wakeOpenersOfRedPulls = async (
  project: GitProject,
  token: string,
  pulls: ReadonlyArray<ListedPull>,
): Promise<void> => {
  const openers = await openersOfPulls(
    project.userId,
    project.id,
    pulls.map(({ number }) => number),
  );
  for (const pull of pulls) {
    const opener = openers.get(pull.number);
    if (opener === undefined || opener.ciWokenHeadSha === pull.headSha) continue;
    const key = `${project.id}:${pull.number}`;
    try {
      const snapshot = await snapshotOf(token, project.slug, pull.headSha);
      const failed = failedChecksOfFinishedRun(snapshot);
      if (failed.length === 0) continue;
      const { fence, note } = boundary();
      const live = await liveEndStored(opener.openedBySessionId);
      await sendHubMessage(project.userId, live, redCiMessage(pull, failed, fence, note), null);
      await markWokenAtHead(project.userId, project.id, pull.number, pull.headSha);
      noteProblem(key, null);
    } catch (error) {
      if (stopsUser(error)) throw error;
      const problem = error instanceof Error ? error.message : String(error);
      noteProblem(
        key,
        `The hub could not wake the opener of pull request #${pull.number} of project ${project.id} about its red CI: ${problem}`,
      );
      if (!(error instanceof GithubError)) console.error(error);
    }
  }
};
