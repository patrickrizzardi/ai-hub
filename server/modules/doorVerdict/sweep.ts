import Project from '../../database/models/Project';
import { GithubError } from '../github/client';
import type { GithubErrorKind } from '../github/client';
import { listOpenPulls } from '../pullList/githubPulls';
import { readPublicOrigin } from '../proofComment/publicOrigin';
import type { PublicOrigin } from '../proofComment/publicOrigin';
import { syncProofComment } from '../proofComment/sync';
import type { ProofCommentTarget } from '../proofComment/sync';
import { isRulesSyncHead } from '../rulesSync/syncPullRequest';
import { WorktreeError } from '../worktrees/errors';
import { asGithub, gitTokenOf, repoProjectFrom } from '../worktrees/project';
import { withPullLock } from '../autoMerge';
import { releaseWaitingPulls } from '../autoMerge/releaseSweep';
import { markProjectSyncFailed, openPullsOf, syncProjectPulls } from '../githubPulls';
import { keepWebhookRegistered } from '../githubWebhook';
import { snapshotOf } from '../sessions';
import { messageOpenersOfPulls } from '../ciWake/ciWake';
import { keepRequiredChecks } from '../requiredChecks/keep';
import { asBackground } from '../github/callContext';
import { DoorVerdictError } from './errors';
import { refreshVerdict } from './refresh';
import { lastFinishedDriveEnds, verdictStatesByPull } from './store';
import { verdictIsStale } from './staleness';

/*
 * The verdict sweep: the verdict of every open pull request of every project on GitHub kept current
 * with nobody opening it (shared/validation/DoorVerdict.ts). One timer chain in the hub process
 * (startVerdictSweep, from main.ts): a pass at start and then SWEEP_INTERVAL_MS after each pass
 * ends, never two at once; a test drives one pass with sweepVerdicts().
 *
 * A pass reads each project's open pull requests (one request per 100) with its owner's token and
 * computes, through refreshVerdict, only the verdicts staleness.ts calls stale. A project's rules-sync
 * pull requests show no verdict, so they get none. When GitHub refuses a user's token (rate limit
 * spent, or revoked) the pass leaves that user's remaining projects for the next pass. A problem
 * with a project is logged when it first appears or changes, not on every pass, and so is a project
 * left for the next pass. The hub's own release of waiting pull requests (autoMerge/releaseSweep.ts)
 * runs first, project by project, for every project set to never ask, and last in a project's turn
 * for one set to gated.
 *
 * Once a pull request's verdict at its current head is stored, the pass keeps the hub's proof
 * comment on it current (modules/proofComment/): posted the first time, edited in place after, and
 * no request when the text is what it already says. Without HUB_PUBLIC_URL no comment is made and
 * that is logged once. A refused write is kept in the comment's row and logged like any problem.
 */

export const SWEEP_INTERVAL_MS = 2 * 60_000;

interface SweepSummary {
  projects: number;
  listed: number;
  refreshed: number;
  commented: number;
}

const lastProblems = new Map<number, string>();

let lastOriginProblem: string | null = null;

const noteOriginProblem = (problem: string | null): void => {
  if (problem !== null && problem !== lastOriginProblem) console.warn(problem);
  lastOriginProblem = problem;
};

const noteProblem = (projectId: number, problem: string | null): void => {
  if (problem === null) {
    lastProblems.delete(projectId);
  } else if (lastProblems.get(projectId) !== problem) {
    lastProblems.set(projectId, problem);
    console.warn(`The verdict sweep skipped project ${projectId}: ${problem}`);
  }
};

const problemOf = (error: unknown): string => {
  if (
    error instanceof GithubError ||
    error instanceof WorktreeError ||
    error instanceof DoorVerdictError
  ) {
    return error.message;
  }
  throw error;
};

const githubKindOf = (error: unknown): GithubErrorKind | null => {
  if (error instanceof GithubError) return error.kind;
  if (error instanceof DoorVerdictError) return error.githubKind;
  return null;
};

const stopsUser = (error: unknown): boolean => {
  const kind = githubKindOf(error);
  return kind === 'rateLimited' || kind === 'auth';
};

interface CommentPass {
  origin: PublicOrigin;
  // users whose token may not comment: no more comment writes for them this pass
  stopped: Set<number>;
  written: number;
  // the first refusal of the project being swept, null when none
  problem: string | null;
}

const keepCommentCurrent = async (
  pass: CommentPass,
  target: Omit<ProofCommentTarget, 'origin'>,
): Promise<void> => {
  const { origin } = pass;
  if (!origin.ok || pass.stopped.has(target.userId)) return;
  const result = await asBackground('proofComment', async () =>
    syncProofComment({ ...target, origin: origin.origin }),
  );
  if (result.kind === 'posted' || result.kind === 'edited') pass.written += 1;
  if (result.kind !== 'failed') return;
  if (stopsUser(result.error)) throw result.error;
  if (result.error.kind === 'permission') pass.stopped.add(target.userId);
  pass.problem ??= `its proof comment on pull request ${target.prNumber} was not written: ${result.error.message}`;
};

const SKIPPED_FOR_USER =
  "an earlier project of the same owner met a GitHub refusal in this pass (rate limit, the hub's background budget, or a refused token), so it waits for the next pass";

const releaseNeverAskProjects = async (rows: ReadonlyArray<Project>, now: Date): Promise<void> => {
  const stoppedUsers = new Set<number>();
  for (const row of rows) {
    const project = repoProjectFrom(row);
    if (project.github === null || project.gitApprovals.merge !== 'never') continue;
    if (stoppedUsers.has(project.userId)) {
      noteProblem(project.id, SKIPPED_FOR_USER);
      continue;
    }
    try {
      const token = await gitTokenOf(project.userId);
      const { slug } = project.github;
      await asBackground('releaseSweep', async () => {
        const pulls = await openPullsOf({ userId: project.userId, id: project.id, slug }, token);
        await releaseWaitingPulls(asGithub(project), token, pulls, now);
      });
    } catch (error) {
      if (stopsUser(error)) stoppedUsers.add(project.userId);
      noteProblem(project.id, problemOf(error));
    }
  }
};

const listOpenPullsOrMarkFailed = async (
  project: { userId: number; id: number },
  token: string,
  slug: string,
): Promise<Awaited<ReturnType<typeof listOpenPulls>>> => {
  try {
    return await listOpenPulls(token, slug);
  } catch (error) {
    await markProjectSyncFailed(project.userId, project.id);
    throw error;
  }
};

const syncStoredPulls = async (
  target: Parameters<typeof syncProjectPulls>[0],
  pulls: Parameters<typeof syncProjectPulls>[1],
): Promise<string | null> => {
  try {
    await syncProjectPulls(target, pulls);
    return null;
  } catch (error) {
    await markProjectSyncFailed(target.userId, target.projectId);
    if (stopsUser(error)) throw error;
    return `Storing the pull requests of ${target.slug} failed: ${problemOf(error)}`;
  }
};

const sweepOnce = async (now: Date): Promise<SweepSummary> => {
  const summary: SweepSummary = { projects: 0, listed: 0, refreshed: 0, commented: 0 };
  const stoppedUsers = new Set<number>();
  const origin = readPublicOrigin();
  noteOriginProblem(origin.ok ? null : origin.problem);
  const comments: CommentPass = { origin, stopped: new Set(), written: 0, problem: null };
  const rows = await Project.findAll({ order: [['id', 'ASC']] });
  await releaseNeverAskProjects(rows, now);
  for (const row of rows) {
    const project = repoProjectFrom(row);
    if (project.github === null) continue;
    if (stoppedUsers.has(project.userId)) {
      noteProblem(project.id, SKIPPED_FOR_USER);
      continue;
    }
    const { slug } = project.github;
    summary.projects += 1;
    comments.problem = null;
    try {
      const token = await gitTokenOf(project.userId);
      await keepRequiredChecks(
        project.userId,
        { id: project.id, slug, gitApprovals: project.gitApprovals },
        token,
      );
      await keepWebhookRegistered(asGithub(project), token);
      const pulls = await listOpenPullsOrMarkFailed(project, token, slug);
      summary.listed += pulls.length;
      const stored = await verdictStatesByPull(
        project.userId,
        project.id,
        pulls.map((pull) => pull.number),
      );
      const driveEnds = await lastFinishedDriveEnds(project.userId, project.id, pulls);
      for (const pull of pulls) {
        if (isRulesSyncHead({ ref: pull.headRef, repoSlug: pull.headRepoSlug }, slug)) continue;
        if (
          verdictIsStale(pull, stored.get(pull.number) ?? [], now, driveEnds.get(pull.number) ?? [])
        ) {
          const result = await refreshVerdict(project.userId, project.id, pull.number);
          summary.refreshed += 1;
          if (!result.ok && stopsUser(result.error)) throw result.error;
        }
        await withPullLock(project.id, pull.number, async () =>
          keepCommentCurrent(comments, {
            userId: project.userId,
            projectId: project.id,
            slug,
            token,
            prNumber: pull.number,
            headSha: pull.headSha,
            merge: project.gitApprovals.merge,
          }),
        );
      }
      if (project.gitApprovals.merge !== 'never') {
        await asBackground('releaseSweep', async () =>
          releaseWaitingPulls(asGithub(project), token, pulls, now),
        );
      }
      await asBackground('ciWake', async () =>
        messageOpenersOfPulls(asGithub(project), token, pulls),
      );
      const syncProblem = await syncStoredPulls(
        {
          userId: project.userId,
          projectId: project.id,
          slug,
          token,
          readCiSnapshot: async (headSha) => snapshotOf(token, slug, headSha),
        },
        pulls,
      );
      noteProblem(project.id, syncProblem ?? comments.problem);
    } catch (error) {
      if (stopsUser(error)) stoppedUsers.add(project.userId);
      noteProblem(project.id, problemOf(error));
    }
  }
  summary.commented = comments.written;
  return summary;
};

export const sweepVerdicts = async (now: Date = new Date()): Promise<SweepSummary> =>
  asBackground('verdictSweep', async () => sweepOnce(now));

// Starts the sweep and returns a function that stops it.
export const startVerdictSweep = (): (() => void) => {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const pass = async (): Promise<void> => {
    try {
      await sweepVerdicts();
    } catch (error) {
      console.error('The verdict sweep failed', error);
    }
    if (!stopped) schedule(SWEEP_INTERVAL_MS);
  };
  const schedule = (delayMs: number): void => {
    // unref: a pending wait must not keep the process alive past a shutdown
    timer = setTimeout(() => void pass(), delayMs);
    timer.unref();
  };
  schedule(0);
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
  };
};
