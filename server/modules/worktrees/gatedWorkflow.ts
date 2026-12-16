import type { GitChangeFields } from '../../../shared/validation/LibraryChange';
import { shortSha as short } from '../git/git';
import { GithubError, githubApi } from '../github/client';
import { pause } from '../github/pause';
import { WorktreeError } from './errors';
import type { GitActionDone } from './gated';
import { remoteBranchTip } from './github';
import { insertWatch } from '../../ciRunWatch/store';
import { gitProjectOf, gitTokenOf } from './project';

/*
 * The gated action workflowDispatch (worktrees/gated.ts RUNNERS; sessions/hubGitWorkflows.ts asks
 * for it): kept in a file of its own, as it shares nothing with the worktree actions there.
 */

// workflow_dispatch's read-back: the run it started is looked for on GitHub up to this many times,
// waiting this long between looks (a run is registered a moment after the 204 answer)
const DISPATCH_LOOKS = 3;
const DISPATCH_LOOK_WAIT_MS = 1_000;
// GitHub's clock and the hub's differ: a run counts as started by this dispatch when GitHub dates it
// no earlier than the dispatch, less this much
const DISPATCH_CLOCK_SKEW_MS = 5_000;

interface WorkflowRunAnswer {
  id: number;
  created_at?: string;
  html_url?: string;
  status?: string;
}

const FINISH_MESSAGE_NOTE = 'You will get a hub message when the run finishes.';

interface DispatchedRun {
  userId: number;
  fields: GitChangeFields;
  project: { id: number; slug: string };
  dispatchedAt: number;
  runId: number | null;
}

const watchDispatchedRun = async ({
  userId,
  fields,
  project,
  dispatchedAt,
  runId,
}: DispatchedRun): Promise<string> => {
  const { sessionId, workflow, branch } = fields;
  if (sessionId === undefined || sessionId === null || workflow === undefined || branch === null) {
    return '';
  }
  try {
    await insertWatch({
      userId,
      sessionId,
      projectId: project.id,
      repositorySlug: project.slug,
      target:
        runId === null
          ? {
              kind: 'workflowBranch',
              workflow,
              branch,
              since: new Date(dispatchedAt),
            }
          : { kind: 'run', runId },
    });
    return ` ${FINISH_MESSAGE_NOTE}`;
  } catch (error) {
    console.error('Watching the dispatched run failed', error);
    return '';
  }
};

/*
 * Starts a workflow with a workflow_dispatch trigger on a branch (POST .../dispatches, which answers
 * 204 and no run id), then reads back from GitHub the newest run of that workflow on that branch
 * from the dispatch on (workflow_dispatch event), since a refusal or a dropped event would otherwise
 * look like success. The read-back never throws: the dispatch has happened by then, and a retried
 * approval would start a second run. Several runs a second apart are not told apart: the newest wins,
 * so the answer names it as the newest since the dispatch, not as certainly this one.
 * O(DISPATCH_LOOKS) GitHub requests, plus one to check the branch's tip.
 */
export const workflowDispatchRun = async (
  userId: number,
  fields: GitChangeFields,
): Promise<GitActionDone> => {
  const { workflow, branch, commit } = fields;
  if (workflow === undefined || branch === null || commit === null) {
    throw new Error('A workflowDispatch request names no workflow, branch or commit');
  }
  const project = await gitProjectOf(userId, fields.projectId);
  const token = await gitTokenOf(userId);
  // GitHub runs the workflow file of the branch's tip, and a dispatch cannot name a commit: refused
  // once the branch has moved on from the commit the request named, as pushes and merges are
  const tip = await remoteBranchTip(token, project.slug, branch);
  if (tip !== commit) {
    throw new WorktreeError(
      tip === null
        ? `The branch ${branch} is no longer on GitHub, so nothing was started.`
        : `The branch ${branch} has moved on from ${short(commit)} to ${short(tip)} since the start of ${workflow} was asked for, so nothing was started. Ask again.`,
    );
  }
  const base = `/repos/${project.slug}/actions/workflows/${encodeURIComponent(workflow)}`;
  const dispatchedAt = Date.now();
  await githubApi.request(token, 'POST', `${base}/dispatches`, {
    ref: branch,
    ...(fields.inputs === undefined ? {} : { inputs: fields.inputs }),
  });
  const started = `Asked GitHub to start the workflow ${workflow} on the branch ${branch}.`;
  for (let look = 0; look < DISPATCH_LOOKS; look += 1) {
    if (look > 0) await pause(DISPATCH_LOOK_WAIT_MS);
    try {
      // one page, newest first: a list read would follow every page of the workflow's older runs
      const answer = await githubApi.request<{ workflow_runs?: Array<WorkflowRunAnswer> } | null>(
        token,
        'GET',
        `${base}/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=10`,
      );
      const [since] = (answer?.workflow_runs ?? [])
        .filter((run) => Date.parse(run.created_at ?? '') >= dispatchedAt - DISPATCH_CLOCK_SKEW_MS)
        .toSorted((first, second) => second.id - first.id);
      if (since !== undefined) {
        const watched = await watchDispatchedRun({
          userId,
          fields,
          project,
          dispatchedAt,
          runId: since.id,
        });
        return {
          targetId: project.id,
          text: `${started} The newest run of that workflow on that branch since the dispatch is run ${since.id} (${since.status ?? 'status unknown'})${since.html_url === undefined ? '' : `: ${since.html_url}`}. Another run started at the same moment would look the same here; read the branch's runs with ci_runs.${watched}`,
        };
      }
    } catch (error) {
      if (!(error instanceof GithubError)) throw error;
      const watched = await watchDispatchedRun({
        userId,
        fields,
        project,
        dispatchedAt,
        runId: null,
      });
      return {
        targetId: project.id,
        text: `${started} Reading the run back failed (${error.message}); read the branch's runs with ci_runs.${watched}`,
      };
    }
  }
  const watched = await watchDispatchedRun({ userId, fields, project, dispatchedAt, runId: null });
  return {
    targetId: project.id,
    text: `${started} No run of it had registered on GitHub yet when this looked; read the branch's runs with ci_runs. If none appears, the workflow has no workflow_dispatch trigger on that branch.${watched}`,
  };
};
