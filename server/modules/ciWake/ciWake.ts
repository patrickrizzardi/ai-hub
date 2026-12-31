import { proofHolds, readFrontEndProof } from '../doorVerdict';
import { asBackground } from '../github';
import { GithubError } from '../github/client';
import { storedPullsAtHead } from '../githubPulls';
import type { ListedPull } from '../pullList/githubPulls';
import { sendHubMessage } from '../sessions/dispatch';
import { liveEndStored } from '../sessions/handedOff';
import { boundary } from '../sessions/hubGitContext';
import type { Fence } from '../sessions/hubGitContext';
import { snapshotOf } from '../sessions/hubGitCi';
import type { Snapshot } from '../sessions/hubGitCi';
import type { GitProject } from '../worktrees/project';
import { markNudgedAtHead, markWokenAtHead, openersOfPulls } from './store';
import type { PullOpener } from './store';
import { proofNudgeMessage } from './proofNudge';
import { errorText } from '../../../shared/utils/errorText';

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

const passedCiMessage = (
  pull: { number: number; headSha: string },
  checks: ReadonlyArray<FailedCheck>,
  note: () => string | null,
): string => {
  const skipped = checks.filter((check) => check.verdict === 'skipped').length;
  return [
    `The checks on pull request #${pull.number} (head ${pull.headSha.slice(0, SHORT_SHA_LENGTH)}, full sha ${pull.headSha}) have finished and none failed: ${checks.length - skipped} passed${skipped === 0 ? '' : `, ${skipped} skipped`}. You opened this pull request, so the hub tells you; nobody else was told. This message comes once per head commit.`,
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

const checksAllPassed = (snapshot: Snapshot): boolean =>
  snapshot.checks.length > 0 &&
  snapshot.running === 0 &&
  snapshot.checks.every((check) => check.verdict === 'pass' || check.verdict === 'skipped');

type WakePull = Pick<ListedPull, 'number' | 'headSha' | 'baseRef'>;

export const messageOpenersOfPulls = async (
  project: GitProject,
  token: string,
  pulls: ReadonlyArray<WakePull>,
): Promise<void> => {
  const openers = await openersOfPulls(
    project.userId,
    project.id,
    pulls.map(({ number }) => number),
  );
  for (const pull of pulls) {
    const opener = openers.get(pull.number);
    if (opener === undefined) continue;
    const wakeable = opener.ciWokenHeadSha !== pull.headSha;
    const nudgeable = opener.proofNudgedHeadSha !== pull.headSha;
    if (!wakeable && !nudgeable) continue;
    const key = `${project.id}:${pull.number}`;
    try {
      const snapshot = await snapshotOf(token, project.slug, pull.headSha);
      const failed = failedChecksOfFinishedRun(snapshot);
      if (failed.length > 0) {
        if (wakeable) await wakeOpener(project, pull, opener, failed);
      } else if (checksAllPassed(snapshot)) {
        const nudged = nudgeable && (await nudgeOpener(project, token, pull, opener));
        if (wakeable && !nudged) await tellOpenerPassed(project, pull, opener, snapshot);
      }
      noteProblem(key, null);
    } catch (error) {
      if (stopsUser(error)) throw error;
      const problem = errorText(error);
      noteProblem(
        key,
        `The hub could not message the opener of pull request #${pull.number} of project ${project.id} about its checks or front-end proof: ${problem}`,
      );
      if (!(error instanceof GithubError)) console.error(error);
    }
  }
};

const wakeOpener = async (
  project: GitProject,
  pull: WakePull,
  opener: PullOpener,
  failed: ReadonlyArray<FailedCheck>,
): Promise<void> => {
  const { fence, note } = boundary();
  const live = await liveEndStored(opener.openedBySessionId);
  await sendHubMessage(project.userId, live, redCiMessage(pull, failed, fence, note), null);
  await markWokenAtHead(project.userId, project.id, pull.number, pull.headSha);
};

const tellOpenerPassed = async (
  project: GitProject,
  pull: WakePull,
  opener: PullOpener,
  snapshot: Snapshot,
): Promise<void> => {
  const { note } = boundary();
  const live = await liveEndStored(opener.openedBySessionId);
  await sendHubMessage(project.userId, live, passedCiMessage(pull, snapshot.checks, note), null);
  await markWokenAtHead(project.userId, project.id, pull.number, pull.headSha);
};

const nudgeOpener = async (
  project: GitProject,
  token: string,
  pull: WakePull,
  opener: PullOpener,
): Promise<boolean> => {
  const proof = await readFrontEndProof({
    userId: project.userId,
    projectId: project.id,
    token,
    slug: project.slug,
    baseRef: pull.baseRef,
    headSha: pull.headSha,
    prNumber: pull.number,
  });
  if (proof.kind !== 'judged' || !proofHolds(proof)) return false;
  const { fence, note } = boundary();
  const live = await liveEndStored(opener.openedBySessionId);
  await sendHubMessage(project.userId, live, proofNudgeMessage(pull, proof, fence, note), null);
  await markNudgedAtHead(project.userId, project.id, pull.number, pull.headSha);
  if (opener.ciWokenHeadSha !== pull.headSha) {
    await markWokenAtHead(project.userId, project.id, pull.number, pull.headSha);
  }
  return true;
};

export const messageOpenersAtHead = async (
  project: GitProject,
  token: string,
  headSha: string,
): Promise<void> => {
  const pulls = await storedPullsAtHead(project.userId, project.id, headSha);
  if (pulls.length > 0) {
    await asBackground('ciWake', async () => messageOpenersOfPulls(project, token, pulls));
  }
};
