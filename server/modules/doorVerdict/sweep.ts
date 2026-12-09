import Project from '../../database/models/Project';
import { GithubError } from '../github/client';
import type { GithubErrorKind } from '../github/client';
import { listOpenPulls } from '../pullList/githubPulls';
import { isRulesSyncHead } from '../rulesSync/syncPullRequest';
import { WorktreeError } from '../worktrees/errors';
import { gitTokenOf, repoProjectFrom } from '../worktrees/project';
import { DoorVerdictError } from './errors';
import { refreshVerdict } from './refresh';
import { verdictStatesByPull } from './store';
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
 * with a project is logged when it first appears or changes, not on every pass.
 */

export const SWEEP_INTERVAL_MS = 2 * 60_000;

interface SweepSummary {
  projects: number;
  listed: number;
  refreshed: number;
}

const lastProblems = new Map<number, string>();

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

export const sweepVerdicts = async (now: Date = new Date()): Promise<SweepSummary> => {
  const summary: SweepSummary = { projects: 0, listed: 0, refreshed: 0 };
  const stoppedUsers = new Set<number>();
  const rows = await Project.findAll({ order: [['id', 'ASC']] });
  for (const row of rows) {
    const project = repoProjectFrom(row);
    if (project.github === null || stoppedUsers.has(project.userId)) continue;
    const { slug } = project.github;
    summary.projects += 1;
    try {
      const { pulls } = await listOpenPulls(await gitTokenOf(project.userId), slug);
      summary.listed += pulls.length;
      const stored = await verdictStatesByPull(
        project.userId,
        project.id,
        pulls.map((pull) => pull.number),
      );
      for (const pull of pulls) {
        if (isRulesSyncHead({ ref: pull.headRef, repoSlug: pull.headRepoSlug }, slug)) continue;
        if (!verdictIsStale(pull, stored.get(pull.number) ?? [], now)) continue;
        const result = await refreshVerdict(project.userId, project.id, pull.number);
        summary.refreshed += 1;
        if (!result.ok && stopsUser(result.error)) throw result.error;
      }
      noteProblem(project.id, null);
    } catch (error) {
      if (stopsUser(error)) stoppedUsers.add(project.userId);
      noteProblem(project.id, problemOf(error));
    }
  }
  return summary;
};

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
