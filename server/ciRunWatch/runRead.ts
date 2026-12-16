import { GithubError, githubApi } from '../modules/github/client';
import type { RunTarget } from './store';

export interface RunJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
}

export interface RunSnapshot {
  runId: number;
  workflowName: string;
  event: string;
  status: string;
  conclusion: string | null;
  url: string;
  headSha: string;
  branch: string;
  createdAt: string;
}

interface RunAnswer {
  id: number;
  name?: string;
  display_title?: string;
  event?: string;
  status?: string;
  conclusion?: string | null;
  html_url?: string;
  head_sha?: string;
  head_branch?: string | null;
  created_at?: string;
}

interface JobsAnswer {
  jobs?: Array<{ id: number; name?: string; status?: string; conclusion?: string | null }>;
}

const FIRST_PAGE_OF_RUNS = 20;
const CLOCK_SKEW_MS = 5_000;

export type RunLookup =
  { kind: 'found'; run: RunSnapshot } | { kind: 'notStartedYet' } | { kind: 'gone' };

const snapshotOf = (answer: RunAnswer): RunSnapshot => ({
  runId: answer.id,
  workflowName: answer.name ?? answer.display_title ?? `run ${answer.id}`,
  event: answer.event ?? '?',
  status: answer.status ?? 'unknown',
  conclusion: answer.conclusion ?? null,
  url: answer.html_url ?? '',
  headSha: answer.head_sha ?? '',
  branch: answer.head_branch ?? '',
  createdAt: answer.created_at ?? '',
});

export const isFinished = (run: RunSnapshot): boolean => run.status === 'completed';
const chosenRun = (runs: Array<RunAnswer>, since: Date): RunAnswer | undefined => {
  const sinceMs = since.getTime() - CLOCK_SKEW_MS;
  const inProgress = runs
    .filter((run) => run.status !== 'completed' && run.status !== undefined)
    .toSorted((first, second) => second.id - first.id);
  const [running] = inProgress;
  if (running !== undefined) return running;
  return runs
    .filter((run) => Date.parse(run.created_at ?? '') >= sinceMs)
    .toSorted((first, second) => first.id - second.id)[0];
};

export const readRun = async (
  token: string,
  slug: string,
  target: RunTarget,
): Promise<RunLookup> => {
  try {
    if (target.kind === 'run') {
      const answer = await githubApi.request<RunAnswer>(
        token,
        'GET',
        `/repos/${slug}/actions/runs/${target.runId}`,
      );
      return { kind: 'found', run: snapshotOf(answer) };
    }
    const answer = await githubApi.request<{ workflow_runs?: Array<RunAnswer> } | null>(
      token,
      'GET',
      `/repos/${slug}/actions/workflows/${encodeURIComponent(target.workflow)}/runs?branch=${encodeURIComponent(target.branch)}&per_page=${FIRST_PAGE_OF_RUNS}`,
    );
    const run = chosenRun(answer?.workflow_runs ?? [], target.since);
    return run === undefined ? { kind: 'notStartedYet' } : { kind: 'found', run: snapshotOf(run) };
  } catch (error) {
    if (error instanceof GithubError && error.kind === 'notFound') return { kind: 'gone' };
    throw error;
  }
};

export const readJobs = async (
  token: string,
  slug: string,
  runId: number,
): Promise<Array<RunJob>> => {
  const answer = await githubApi.request<JobsAnswer>(
    token,
    'GET',
    `/repos/${slug}/actions/runs/${runId}/jobs?per_page=100`,
  );
  return (answer.jobs ?? []).map((job) => ({
    id: job.id,
    name: job.name ?? `job ${job.id}`,
    status: job.status ?? 'unknown',
    conclusion: job.conclusion ?? null,
  }));
};
