import type { Fence } from '../modules/sessions/hubGitContext';
import { short } from '../modules/sessions/hubGitContext';
import { failingJobLog } from '../modules/sessions/hubGitCi';
import { GithubError } from '../modules/github/client';
import { isFinished, readJobs } from './runRead';
import type { RunJob, RunSnapshot } from './runRead';

const PASSING_CONCLUSIONS = ['success', 'neutral', 'skipped'];

const runPassed = (run: RunSnapshot): boolean =>
  run.conclusion !== null && PASSING_CONCLUSIONS.includes(run.conclusion);

const outcomeOf = (item: { status: string; conclusion: string | null }): string =>
  item.status === 'completed' ? (item.conclusion ?? 'no conclusion') : item.status;

const jobLine = (job: RunJob, fence: Fence): string =>
  `  job ${fence(job.name)}: ${outcomeOf(job)} (jobId ${job.id})`;

const failedJobOf = (jobs: ReadonlyArray<RunJob>): RunJob | undefined =>
  jobs.find(
    (job) =>
      job.status === 'completed' &&
      job.conclusion !== null &&
      !PASSING_CONCLUSIONS.includes(job.conclusion),
  );

const logTailOf = async (
  token: string,
  slug: string,
  job: RunJob,
  fence: Fence,
): Promise<string> => {
  try {
    return await failingJobLog(token, slug, job.id, fence);
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    return `The log of job ${job.id} could not be read (${fence(error.message)}); read it with ci_logs and the jobId.`;
  }
};

export const runReport = async (
  token: string,
  slug: string,
  run: RunSnapshot,
  fence: Fence,
): Promise<string> => {
  const jobs = await readJobs(token, slug, run.runId);
  const finished = isFinished(run);
  const head = `Run ${run.runId} ${fence(run.workflowName)} (${fence(run.event)}) on ${fence(run.branch)}, commit ${short(run.headSha)}: ${
    finished ? `finished, ${outcomeOf(run)}` : `not finished, ${outcomeOf(run)}`
  }. ${fence(run.url)}`;
  const failed = finished && !runPassed(run) ? failedJobOf(jobs) : undefined;
  return [
    head,
    ...jobs.map((job) => jobLine(job, fence)),
    ...(failed === undefined ? [] : [await logTailOf(token, slug, failed, fence)]),
  ].join('\n');
};
