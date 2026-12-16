import { HubToolError } from '../modules/claude/tools/contract';
import type { GitOps } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { isFinished, readRun } from './runRead';
import type { RunLookup } from './runRead';
import { runReport } from './runReport';
import { insertWatch } from './store';
import type { RunTarget } from './store';
import { pause } from '../modules/github/pause';
import { gitTokenOf } from '../modules/worktrees/project';
import { holdSignal } from '../modules/sessions/holdSignal';
import type { GitContext } from '../modules/sessions/hubGitContext';
import { checkedBranch, checkedWorkflow } from '../modules/sessions/hubGitWorkflows';
import { markSessionWaiting } from '../modules/sessions/sessions';

const RUN_POLL_MS = 15_000;
const POLL_RESERVE_MS = 20_000;

type RunWatchOps = 'watchRun' | 'waitForRun';

interface RunNaming {
  runId?: number | undefined;
  workflow?: string | undefined;
  branch?: string | undefined;
}

const targetOf = ({ runId, workflow, branch }: RunNaming): RunTarget => {
  const byRun = runId !== undefined;
  const byWorkflow = workflow !== undefined || branch !== undefined;
  if (byRun === byWorkflow) {
    throw new HubToolError(
      'Name the run either by runId, or by workflow together with branch, not both and not neither. Nothing was done.',
    );
  }
  if (byRun) return { kind: 'run', runId };
  if (workflow === undefined || branch === undefined) {
    throw new HubToolError('A workflow and a branch go together: give both. Nothing was done.');
  }
  return {
    kind: 'workflowBranch',
    workflow: checkedWorkflow(workflow),
    branch: checkedBranch(branch),
    since: new Date(),
  };
};

const namedTarget = (target: RunTarget): string =>
  target.kind === 'run'
    ? `run ${target.runId}`
    : `the run of ${target.workflow} on ${target.branch}`;

export const runWatchOps = (ctx: GitContext, limits: HubToolLimits): Pick<GitOps, RunWatchOps> => {
  const { userId, sessionId, guarded, projectOf } = ctx;

  const refuseGone = (lookup: RunLookup, target: RunTarget, slug: string): void => {
    if (lookup.kind === 'gone') {
      throw new HubToolError(
        `${namedTarget(target)} is not in ${slug} on GitHub. Nothing was done.`,
      );
    }
  };

  return {
    watchRun: async (input) =>
      guarded('mcp__hub__watch_run', async (fence) => {
        const target = targetOf(input);
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        const lookup = await readRun(token, project.slug, target);
        refuseGone(lookup, target, project.slug);
        if (lookup.kind === 'found' && isFinished(lookup.run)) {
          return [
            'It had already finished, so there is nothing to wait for and no watch was made:',
            await runReport(token, project.slug, lookup.run, fence),
          ].join('\n');
        }
        const bound: RunTarget =
          lookup.kind === 'found' ? { kind: 'run', runId: lookup.run.runId } : target;
        const added = await insertWatch({
          userId,
          sessionId,
          projectId: project.id,
          repositorySlug: project.slug,
          target: bound,
        });
        const what =
          lookup.kind === 'found'
            ? `run ${lookup.run.runId} (${fence(lookup.run.status)}) ${fence(lookup.run.url)}`
            : `${namedTarget(target)}, which has not started yet`;
        return added
          ? `Watching ${what}. When it finishes, success or failure, you get a hub message with its conclusion, jobs and, on a failure, the failing step's log tail, also if the hub restarts first. Carry on, or end your turn.`
          : `You already watch ${what}: you get one message when it finishes.`;
      }),

    waitForRun: async (signal, input) =>
      guarded('mcp__hub__wait_for_run', async (fence) => {
        const target = targetOf(input);
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        const deadline = Date.now() + limits.waitMs;
        const resume = markSessionWaiting(userId, sessionId, 'checks');
        const held = holdSignal(sessionId, userId);
        const ending = AbortSignal.any([...(signal === undefined ? [] : [signal]), held.signal]);
        try {
          let last: string | null = null;
          for (;;) {
            if (last !== null && held.signal.aborted) {
              return `Stopped waiting because this session was paused or stopped; the run is still going or has not started. Wait again once you are resumed.\n${last}`;
            }
            if (last !== null && signal?.aborted === true) {
              return `Stopped waiting because this step was stopped; the run is still going or has not started.\n${last}`;
            }
            if (last !== null && deadline - Date.now() <= POLL_RESERVE_MS) {
              return `Stopped waiting after ${Math.round(limits.waitMs / 60_000)} minutes; the run is still going or has not started. Wait again, or carry on.\n${last}`;
            }
            const lookup = await readRun(token, project.slug, target);
            refuseGone(lookup, target, project.slug);
            if (lookup.kind === 'found') {
              const report = await runReport(token, project.slug, lookup.run, fence);
              if (isFinished(lookup.run)) return report;
              last = report;
            } else {
              last = `${namedTarget(target)} has not started yet.`;
            }
            const left = deadline - Date.now() - POLL_RESERVE_MS;
            await pause(Math.max(0, Math.min(RUN_POLL_MS, left)), ending);
          }
        } finally {
          held.stop();
          resume();
        }
      }),
  };
};
