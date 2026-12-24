import type { GitOps } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { GithubError, githubApi } from '../github/client';
import { backupInterval, createGithubWaiter, webhookVerified } from '../githubEvents';
import type { PullSummary } from '../worktrees/github';
import { gitTokenOf } from '../worktrees/project';
import { holdSignal } from './holdSignal';
import { short } from './hubGitContext';
import type { Fence, GitContext } from './hubGitContext';
import { markSessionWaiting } from './sessions';

/*
 * The CI ops (claude/tools/github.ts pr_checks, ci_logs, wait_for_checks, ci_rerun_failed), for the
 * pull request of the session's own worktree branch, or of the branch the call names (any branch
 * pushed to the project's repository, with no worktree needed), at its head commit. A branch may
 * have one open pull request per base: with several open, `base` says which (hubGitContext.ts
 * pullOrRefuse refuses, naming each, when it is left out).
 *
 * A check is an Actions job or any other check run (every page of them), or a commit status (the
 * latest per context, every page). A workflow run on the head commit that is queued or in progress
 * counts as pending too, since its jobs may not have registered yet. wait_for_checks answers that
 * every check has finished only once two polls in a row saw the same finished set, at least
 * SETTLE_MS after the head commit was pushed, so a job that registers late is not missed; when none
 * has registered by then it says so. It polls every CHECKS_POLL_MS, and every LOW_POLL_MS while
 * fewer than LOW_REMAINING GitHub requests are left this hour.
 */

// what a ci_logs answer keeps: the last lines of the failing step's part of the log
const LOG_LINES = 300;
const LOG_BYTES = 2 * 1024 * 1024;
const CHECKS_POLL_MS = 15_000;
const LOW_POLL_MS = 60_000;
const VERIFIED_POLL_MS = 2 * 60_000;
// a finished set is confirmed by a second read this long after (the next delivery may come sooner)
const CONFIRM_MS = 5_000;
const LOW_REMAINING = 300;
const SETTLE_MS = 30_000;
// the time one poll may take (its GitHub reads), held back from the wait so the answer is in time
const POLL_RESERVE_MS = 20_000;

interface CheckRun {
  id: number;
  name?: string;
  status?: string;
  conclusion?: string | null;
  app?: { slug?: string };
  check_suite?: { id?: number };
  html_url?: string;
}

interface CommitStatus {
  context?: string;
  state?: string;
  target_url?: string | null;
}

interface JobAnswer {
  id: number;
  head_sha?: string;
  name?: string;
  conclusion?: string | null;
  steps?: Array<{ name?: string; conclusion?: string | null; started_at?: string | null }>;
}

interface RunAnswer {
  id: number;
  conclusion?: string | null;
  status?: string;
  name?: string;
  workflow_id?: number;
  check_suite_id?: number;
}

export type CheckVerdict = 'pass' | 'fail' | 'pending' | 'skipped';

interface CheckEntry {
  name: string;
  kind: 'Actions job' | 'check run' | 'commit status';
  verdict: CheckVerdict;
  // GitHub's own word, when it says more than the verdict (cancelled, timed_out, ...)
  why: string;
  // an Actions job's id, for ci_logs
  jobId: number | null;
  url: string;
}

// A check run's verdict. Completed with no conclusion is not done; stale was superseded and waits.
export const runVerdict = (
  status: string | undefined,
  conclusion: string | null | undefined,
): CheckVerdict => {
  if (status !== 'completed') return 'pending';
  if (conclusion === null || conclusion === undefined || conclusion === 'stale') return 'pending';
  if (conclusion === 'success' || conclusion === 'neutral') return 'pass';
  if (conclusion === 'skipped') return 'skipped';
  // failure, cancelled, timed_out, action_required, startup_failure and anything new
  return 'fail';
};

export const statusVerdict = (state: string | undefined): CheckVerdict => {
  if (state === 'success') return 'pass';
  if (state === 'pending') return 'pending';
  // failure, error
  return 'fail';
};

export interface Snapshot {
  checks: Array<CheckEntry>;
  // workflow runs on the head commit not finished yet
  running: number;
  remaining: number | null;
}

const latestPerCheck = (runs: Array<CheckRun>, workflows: Array<RunAnswer>): Array<CheckRun> => {
  const workflowOfSuite = new Map<number, number>();
  for (const workflow of workflows) {
    if (workflow.check_suite_id !== undefined && workflow.workflow_id !== undefined) {
      workflowOfSuite.set(workflow.check_suite_id, workflow.workflow_id);
    }
  }
  const keyOf = (run: CheckRun): string => {
    const workflowId =
      run.check_suite?.id === undefined ? undefined : workflowOfSuite.get(run.check_suite.id);
    return `${workflowId === undefined ? `app:${run.app?.slug ?? ''}` : `workflow:${workflowId}`}|${run.name ?? `check ${run.id}`}`;
  };
  const newest = new Map<string, CheckRun>();
  for (const run of runs) {
    const key = keyOf(run);
    const held = newest.get(key);
    if (held === undefined || run.id > held.id) newest.set(key, run);
  }
  return runs.filter((run) => newest.get(keyOf(run)) === run);
};

export const snapshotOf = async (token: string, slug: string, sha: string): Promise<Snapshot> => {
  const runs = await githubApi.list<CheckRun>(
    token,
    `/repos/${slug}/commits/${sha}/check-runs?per_page=100`,
    (answer) => (answer as { check_runs?: Array<CheckRun> } | null)?.check_runs ?? [],
  );
  const statuses = await githubApi.list<CommitStatus>(
    token,
    `/repos/${slug}/commits/${sha}/status?per_page=100`,
    (answer) => (answer as { statuses?: Array<CommitStatus> } | null)?.statuses ?? [],
  );
  const workflows = await githubApi.list<RunAnswer>(
    token,
    `/repos/${slug}/actions/runs?head_sha=${sha}&per_page=100`,
    (answer) => (answer as { workflow_runs?: Array<RunAnswer> } | null)?.workflow_runs ?? [],
  );
  const checks: Array<CheckEntry> = [
    ...latestPerCheck(runs.items, workflows.items).map((run): CheckEntry => {
      const actions = run.app?.slug === 'github-actions';
      return {
        name: run.name ?? `check ${run.id}`,
        kind: actions ? 'Actions job' : 'check run',
        verdict: runVerdict(run.status, run.conclusion),
        why:
          run.status === 'completed' ? (run.conclusion ?? 'no conclusion yet') : (run.status ?? ''),
        jobId: actions ? run.id : null,
        url: run.html_url ?? '',
      };
    }),
    ...statuses.items.map((status): CheckEntry => ({
      name: status.context ?? 'status',
      kind: 'commit status',
      verdict: statusVerdict(status.state),
      why: status.state ?? '',
      jobId: null,
      url: status.target_url ?? '',
    })),
  ];
  const running = workflows.items.filter((run) => run.status !== 'completed').length;
  const remaining = [runs.remaining, statuses.remaining, workflows.remaining]
    .filter((left): left is number => left !== null)
    .reduce<number | null>((low, left) => (low === null ? left : Math.min(low, left)), null);
  return { checks, running, remaining };
};

const checksText = (pull: PullSummary, { checks, running }: Snapshot, fence: Fence): string => {
  const count = (verdict: CheckVerdict): number =>
    checks.filter((check) => check.verdict === verdict).length;
  if (checks.length === 0) {
    return `Pull request #${pull.number}, head ${short(pull.headSha)}: no checks or statuses have registered for this commit yet${running === 0 ? '' : `; ${running} workflow runs are starting`}.`;
  }
  return [
    `Pull request #${pull.number}, head ${short(pull.headSha)}: ${count('pass')} passed, ${count('fail')} failed, ${count('pending')} pending, ${count('skipped')} skipped${running === 0 ? '' : `; ${running} workflow runs not finished`}.`,
    ...checks.map(
      (check) =>
        `  ${check.verdict.padEnd(7)} ${check.kind}: ${fence(check.name)}${['pass', 'pending'].includes(check.verdict) || check.why === '' ? '' : ` (${fence(check.why)})`}${check.jobId === null ? '' : ` (jobId ${check.jobId})`}${check.url === '' ? '' : ` ${fence(check.url)}`}`,
    ),
    ...(count('fail') > 0
      ? [
          'Read a failing Actions job with ci_logs and its jobId; rerun the failed jobs with ci_rerun_failed.',
        ]
      : []),
  ].join('\n');
};

// The part of a job's log from the failing step's start on (each line starts with its time), and
// of that the last LOG_LINES lines.
const failingPart = (log: string, startedAt: string | null): string => {
  const lines = log.split('\n');
  const start =
    startedAt === null
      ? -1
      : lines.findIndex((line) => {
          const stamp = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/.exec(line)?.[1];
          return stamp !== undefined && Date.parse(stamp) >= Date.parse(startedAt);
        });
  const part = start === -1 ? lines : lines.slice(start);
  return part.slice(-LOG_LINES).join('\n');
};

export const failingJobLog = async (
  token: string,
  slug: string,
  jobId: number,
  fence: Fence,
): Promise<string> => {
  const job = await githubApi.request<JobAnswer>(
    token,
    'GET',
    `/repos/${slug}/actions/jobs/${jobId}`,
  );
  const failed = (job.steps ?? []).find((step) => step.conclusion === 'failure');
  const log = await githubApi.jobLog(token, slug, jobId, LOG_BYTES);
  const part = failingPart(log, failed?.started_at ?? null);
  return [
    `Job ${jobId} ${fence(job.name ?? '')}: ${job.conclusion ?? 'not finished'}. ${
      failed === undefined
        ? `No step failed, so this is the last ${LOG_LINES} lines of the whole log at most:`
        : `Failing step ${fence(failed.name ?? '?')}; the log from its start on, the last ${LOG_LINES} lines at most:`
    }`,
    fence(part),
  ].join('\n');
};

// The finished set a poll saw, to compare with the next.
const finishedKey = ({ checks }: Snapshot): string =>
  checks
    .map((check) => `${check.kind}:${check.name}:${check.verdict}`)
    .toSorted()
    .join('|');

export const isPending = (snapshot: Snapshot): boolean =>
  snapshot.running > 0 || snapshot.checks.some((check) => check.verdict === 'pending');

type CiOps = 'checks' | 'ciLogs' | 'waitForChecks' | 'ciRerunFailed';

export const ciOps = (ctx: GitContext, limits: HubToolLimits): Pick<GitOps, CiOps> => {
  const { userId, sessionId, guarded, projectOf, targetOf, pullOrRefuse } = ctx;

  return {
    checks: async ({ branch, base }) =>
      guarded('mcp__hub__pr_checks', async (fence) => {
        const target = await targetOf(branch);
        const { project } = target;
        const token = await gitTokenOf(userId);
        const pull = await pullOrRefuse(token, target, { base, fence });
        return checksText(pull, await snapshotOf(token, project.slug, pull.headSha), fence);
      }),

    ciLogs: async ({ jobId }) =>
      guarded('mcp__hub__ci_logs', async (fence) => {
        const { slug } = await projectOf();
        const token = await gitTokenOf(userId);
        return failingJobLog(token, slug, jobId, fence);
      }),

    waitForChecks: async (signal, { branch, base }) =>
      guarded('mcp__hub__wait_for_checks', async (fence) => {
        const target = await targetOf(branch);
        const { project, row } = target;
        const token = await gitTokenOf(userId);
        const deadline = Date.now() + limits.waitMs;
        // The head was pushed at the latest when the hub last recorded a change to the session's own
        // worktree. A branch with no worktree of this session has no such record, so its head
        // counts as pushed when the wait starts: the settle time then always runs in full.
        const pushedAt = row === null ? Date.now() : row.updatedAt.getTime();
        const resume = markSessionWaiting(userId, sessionId, 'checks');
        // a pause or stop on this session ends the wait, at once when one stands (holdWake.ts)
        const held = holdSignal(sessionId, userId);
        const ending = AbortSignal.any([...(signal === undefined ? [] : [signal]), held.signal]);
        const interest: { projectId: number; headSha: string | undefined } = {
          projectId: project.id,
          headSha: undefined,
        };
        const events = createGithubWaiter(interest);
        try {
          let previous: string | null = null;
          let last: string | null = null;
          for (;;) {
            // checked before a poll starts, with its time held back, so the answer never overruns
            // the tool's cap and nothing more is read once the step is stopped
            if (last !== null && held.signal.aborted) {
              return `Stopped waiting because this session was paused or stopped; checks are still running or have not started. Wait again once you are resumed.\n${last}`;
            }
            if (last !== null && signal?.aborted === true) {
              return `Stopped waiting because this step was stopped; checks are still running or have not started.\n${last}`;
            }
            if (last !== null && deadline - Date.now() <= POLL_RESERVE_MS) {
              return `Stopped waiting after ${Math.round(limits.waitMs / 60_000)} minutes; checks are still running or have not started. Wait again, or carry on.\n${last}`;
            }
            const pull = await pullOrRefuse(token, target, { base, fence });
            interest.headSha = pull.headSha;
            const snapshot = await snapshotOf(token, project.slug, pull.headSha);
            const text = checksText(pull, snapshot, fence);
            const settled = Date.now() - pushedAt >= SETTLE_MS;
            const key = finishedKey(snapshot);
            if (!isPending(snapshot) && settled && previous === key) {
              return snapshot.checks.length === 0
                ? `No checks registered for pull request #${pull.number}'s head commit ${short(pull.headSha)}: this repository may run no CI on it.\n${text}`
                : `Every check has finished.\n${text}`;
            }
            previous = isPending(snapshot) ? null : key;
            last = text;
            const left = deadline - Date.now() - POLL_RESERVE_MS;
            const low = snapshot.remaining !== null && snapshot.remaining < LOW_REMAINING;
            const backupMs = low
              ? LOW_POLL_MS
              : backupInterval(project.id, {
                  verifiedMs: VERIFIED_POLL_MS,
                  unverifiedMs: CHECKS_POLL_MS,
                });
            const confirmMs =
              webhookVerified(project.id) && !isPending(snapshot)
                ? Math.max(CONFIRM_MS, SETTLE_MS - (Date.now() - pushedAt))
                : backupMs;
            await events.next(Math.max(0, Math.min(backupMs, confirmMs, left)), ending);
          }
        } finally {
          events.stop();
          held.stop();
          resume();
        }
      }),

    ciRerunFailed: async ({ branch, base }) =>
      guarded('mcp__hub__ci_rerun_failed', async (fence) => {
        const target = await targetOf(branch);
        const { project } = target;
        const token = await gitTokenOf(userId);
        const pull = await pullOrRefuse(token, target, { base, fence });
        const runs = await githubApi.list<RunAnswer>(
          token,
          `/repos/${project.slug}/actions/runs?head_sha=${pull.headSha}&per_page=100`,
          (answer) => (answer as { workflow_runs?: Array<RunAnswer> } | null)?.workflow_runs ?? [],
        );
        const failed = runs.items.filter(
          (run) => run.status === 'completed' && runVerdict(run.status, run.conclusion) === 'fail',
        );
        if (failed.length === 0) {
          return `No finished workflow run on pull request #${pull.number}'s head ${short(pull.headSha)} has failed jobs to rerun.`;
        }
        // one refused rerun does not stop the others; the answer says which went and which not
        const rerun: Array<string> = [];
        const refused: Array<string> = [];
        for (const run of failed) {
          const name = fence(run.name ?? String(run.id));
          try {
            await githubApi.request(
              token,
              'POST',
              `/repos/${project.slug}/actions/runs/${run.id}/rerun-failed-jobs`,
            );
            rerun.push(name);
          } catch (error) {
            if (!(error instanceof GithubError)) throw error;
            refused.push(`${name}: ${fence(error.message)}`);
          }
        }
        return [
          rerun.length === 0
            ? 'GitHub took none of the reruns.'
            : `Asked GitHub to rerun the failed jobs of ${rerun.length} workflow ${rerun.length === 1 ? 'run' : 'runs'} (${rerun.join(', ')}). Follow them with wait_for_checks.`,
          ...(refused.length === 0 ? [] : [`Not rerun: ${refused.join('; ')}`]),
        ].join('\n');
      }),
  };
};
