import Project from '../../database/models/Project';
import {
  lastFinishedDriveEnds,
  refreshVerdict,
  verdictIsStale,
  verdictStatesByPull,
} from '../doorVerdict';
import { asBackground } from '../github';
import { readPublicOrigin, syncProofComment } from '../proofComment';
import { listOpenPulls } from '../pullList';
import type { ListedPull } from '../pullList';
import { isRulesSyncHead } from '../rulesSync';
import { asGithub, gitTokenOf, repoProjectFrom } from '../worktrees';
import { withPullLock } from './pullLock';
import { releasePullWhileLocked } from './releaseSweep';

export type EvaluateResult =
  { kind: 'evaluated' } | { kind: 'skipped'; why: string } | { kind: 'failed'; error: Error };

interface Running {
  again: boolean;
  done: Promise<EvaluateResult>;
}

const running = new Map<string, Running>();

const keepProofCommentCurrent = async (
  target: {
    userId: number;
    projectId: number;
    slug: string;
    token: string;
    merge: 'gated' | 'never';
  },
  pull: ListedPull,
): Promise<void> => {
  const origin = readPublicOrigin();
  if (!origin.ok) return;
  const result = await asBackground('proofComment', async () =>
    syncProofComment({
      ...target,
      origin: origin.origin,
      prNumber: pull.number,
      headSha: pull.headSha,
    }),
  );
  if (result.kind === 'failed') {
    console.warn(
      `The proof comment on pull request #${pull.number} of project ${target.projectId} was not written: ${result.error.message}`,
    );
  }
};

const evaluateOnce = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<EvaluateResult> => {
  const row = await Project.findOne({ where: { id: projectId, userId } });
  if (row === null) return { kind: 'skipped', why: 'the project is gone' };
  const repoProject = repoProjectFrom(row);
  if (repoProject.github === null) return { kind: 'skipped', why: 'the project is not on GitHub' };
  const { merge } = repoProject.gitApprovals;
  if (merge !== 'gated' && merge !== 'never') {
    return { kind: 'skipped', why: `the project's merge setting is ${merge}` };
  }
  const project = asGithub(repoProject);
  const token = await gitTokenOf(userId);
  const pull = (await listOpenPulls(token, project.slug)).find(({ number }) => number === prNumber);
  if (pull === undefined) return { kind: 'skipped', why: 'the pull request is not open' };
  if (isRulesSyncHead({ ref: pull.headRef, repoSlug: pull.headRepoSlug }, project.slug)) {
    return { kind: 'skipped', why: 'a rules-sync pull request is never merged by the hub' };
  }
  const now = new Date();
  return withPullLock(projectId, prNumber, async () => {
    const states = (await verdictStatesByPull(userId, projectId, [prNumber])).get(prNumber) ?? [];
    const driveEnds = (await lastFinishedDriveEnds(userId, projectId, [pull])).get(prNumber) ?? [];
    if (verdictIsStale(pull, states, now, driveEnds)) {
      const refreshed = await refreshVerdict(userId, projectId, prNumber);
      if (!refreshed.ok) return { kind: 'failed' as const, error: refreshed.error };
    }
    await keepProofCommentCurrent({ userId, projectId, slug: project.slug, token, merge }, pull);
    await releasePullWhileLocked(project, token, pull, now);
    return { kind: 'evaluated' as const };
  });
};

const evaluateCaught = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<EvaluateResult> => {
  try {
    return await asBackground('mergeEvent', async () => evaluateOnce(userId, projectId, prNumber));
  } catch (error) {
    return { kind: 'failed', error: error instanceof Error ? error : new Error(String(error)) };
  }
};

export const evaluatePull = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<EvaluateResult> => {
  const key = `${projectId}:${prNumber}`;
  const held = running.get(key);
  if (held !== undefined) {
    held.again = true;
    return held.done;
  }
  const entry: Running = { again: false, done: Promise.resolve({ kind: 'evaluated' }) };
  entry.done = (async (): Promise<EvaluateResult> => {
    try {
      let result = await evaluateCaught(userId, projectId, prNumber);
      while (entry.again) {
        entry.again = false;
        result = await evaluateCaught(userId, projectId, prNumber);
      }
      return result;
    } finally {
      running.delete(key);
    }
  })();
  running.set(key, entry);
  return entry.done;
};

const inFlight = new Set<Promise<unknown>>();

const startInBackground = (work: Promise<unknown>): void => {
  const tracked: Promise<void> = work
    .catch((error: unknown) => {
      console.error('A merge evaluation failed unexpectedly', error);
    })
    .then(() => {
      inFlight.delete(tracked);
    });
  inFlight.add(tracked);
};

export const whenEvaluationsSettle = async (): Promise<void> => {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
};

const logFailure = (label: string, result: EvaluateResult): void => {
  if (result.kind === 'failed') {
    console.warn(`Evaluating ${label} for auto-merge failed: ${result.error.message}`);
  }
};

export const evaluatePullSoon = (userId: number, projectId: number, prNumber: number): void => {
  startInBackground(
    evaluatePull(userId, projectId, prNumber).then((result) => {
      logFailure(`pull request #${prNumber} of project ${projectId}`, result);
    }),
  );
};

const MIN_HEAD_PREFIX_LENGTH = 7;

export const evaluatePullsAtHeadSoon = (
  userId: number,
  projectId: number,
  headSha: string,
): void => {
  if (headSha.length < MIN_HEAD_PREFIX_LENGTH) return;
  startInBackground(
    (async (): Promise<void> => {
      try {
        const row = await Project.findOne({ where: { id: projectId, userId } });
        if (row === null) return;
        const project = asGithub(repoProjectFrom(row));
        const token = await gitTokenOf(userId);
        const pulls = await asBackground('mergeEvent', async () =>
          listOpenPulls(token, project.slug),
        );
        for (const pull of pulls.filter(({ headSha: openHead }) => openHead.startsWith(headSha))) {
          logFailure(
            `pull request #${pull.number} of project ${projectId}`,
            await evaluatePull(userId, projectId, pull.number),
          );
        }
      } catch (error) {
        console.warn(
          `Finding the open pull requests at ${headSha.slice(0, 7)} in project ${projectId} for auto-merge failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })(),
  );
};

export const evaluateAfterDriveSoon = (
  userId: number,
  projectId: number,
  pullRequest: { prNumber: number | null; prHeadSha: string | null },
): void => {
  if (pullRequest.prNumber !== null) evaluatePullSoon(userId, projectId, pullRequest.prNumber);
  else if (pullRequest.prHeadSha !== null) {
    evaluatePullsAtHeadSoon(userId, projectId, pullRequest.prHeadSha);
  }
};
