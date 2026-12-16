import { HubToolError } from '../claude/tools/contract';
import type { GitOps } from '../claude/tools/contract';
import { RUNS_SHOWN_DEFAULT, WORKFLOW_NAME } from '../claude/tools/gitOps';
import { githubApi } from '../github/client';
import { isBranchName } from '../../../shared/validation/Worktree';
import { requestFields } from '../worktrees/gated';
import { remoteBranchTip } from '../worktrees/github';
import { gitTokenOf } from '../worktrees/project';
import { short } from './hubGitContext';
import type { Fence, GitContext } from './hubGitContext';

/*
 * The GitHub Actions ops that are about a branch rather than a pull request (claude/tools/github.ts
 * ci_runs, workflow_dispatch), in the session's project's repository with the owner's token. ci_runs
 * reads the workflow runs of any named branch, a pull request's or not (deploys on the default
 * branch, scheduled and manual runs), with each run's jobs. workflow_dispatch starts a workflow that
 * declares the workflow_dispatch trigger on a branch; it is gated by the project's workflowDispatch
 * switch (shared/validation/Project.ts) since a run can be a deploy, and the run itself, with its
 * read-back from GitHub, is worktrees/gated.ts workflowDispatchRun. ci_runs costs 1 + limit GitHub
 * requests (the runs, then each run's jobs, JOB_READS_AT_ONCE at a time): O(limit) time and memory.
 */

const JOB_READS_AT_ONCE = 5;

interface RunAnswer {
  id: number;
  name?: string;
  display_title?: string;
  event?: string;
  status?: string;
  conclusion?: string | null;
  head_sha?: string;
  created_at?: string;
  html_url?: string;
}

interface JobsAnswer {
  jobs?: Array<{ id: number; name?: string; status?: string; conclusion?: string | null }>;
}

const outcomeOf = (status: string | undefined, conclusion: string | null | undefined): string =>
  status === 'completed' ? (conclusion ?? 'no conclusion') : (status ?? 'unknown');

export const checkedBranch = (branch: string): string => {
  if (!isBranchName(branch)) {
    throw new HubToolError(`${JSON.stringify(branch)} is not a branch name.`);
  }
  return branch;
};

export const checkedWorkflow = (workflow: string): string => {
  if (!WORKFLOW_NAME.test(workflow)) {
    throw new HubToolError(
      `${JSON.stringify(workflow)} is not a workflow: name its file (such as deploy.yml) or its numeric id.`,
    );
  }
  return workflow;
};

type WorkflowOps = 'ciRuns' | 'workflowDispatch';

export const workflowOps = (ctx: GitContext): Pick<GitOps, WorkflowOps> => {
  const { userId, sessionId, guarded, projectOf, proposerReason, gated, scrubOut } = ctx;

  const runLine = (run: RunAnswer, fence: Fence): string =>
    `run ${run.id} ${fence(run.name ?? run.display_title ?? '')} (${fence(run.event ?? '?')}): ${outcomeOf(run.status, run.conclusion)}, commit ${short(run.head_sha ?? '')}, started ${run.created_at ?? '?'} ${fence(run.html_url ?? '')}`;

  return {
    ciRuns: async ({ branch, workflow, limit = RUNS_SHOWN_DEFAULT }) =>
      guarded('mcp__hub__ci_runs', async (fence) => {
        checkedBranch(branch);
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        const base =
          workflow === undefined
            ? `/repos/${project.slug}/actions/runs`
            : `/repos/${project.slug}/actions/workflows/${checkedWorkflow(workflow)}/runs`;
        const answer = await githubApi.request<{
          total_count?: number;
          workflow_runs?: Array<RunAnswer>;
        }>(token, 'GET', `${base}?branch=${encodeURIComponent(branch)}&per_page=${limit}`);
        const runs = (answer.workflow_runs ?? []).slice(0, limit);
        if (runs.length === 0) {
          return `No workflow runs on the branch ${fence(branch)}${workflow === undefined ? '' : ` for the workflow ${fence(workflow)}`}.`;
        }
        // each run's jobs, a few runs at a time
        const jobsOf: Array<JobsAnswer> = [];
        for (let start = 0; start < runs.length; start += JOB_READS_AT_ONCE) {
          jobsOf.push(
            ...(await Promise.all(
              runs
                .slice(start, start + JOB_READS_AT_ONCE)
                .map(async (run) =>
                  githubApi.request<JobsAnswer>(
                    token,
                    'GET',
                    `/repos/${project.slug}/actions/runs/${run.id}/jobs?per_page=100`,
                  ),
                ),
            )),
          );
        }
        const total = answer.total_count ?? runs.length;
        return [
          `The ${runs.length} newest workflow ${runs.length === 1 ? 'run' : 'runs'} on the branch ${fence(branch)}${workflow === undefined ? '' : ` for the workflow ${fence(workflow)}`}${total > runs.length ? ` (of ${total})` : ''}, newest first:`,
          ...runs.flatMap((run, at) => [
            runLine(run, fence),
            ...(jobsOf[at]?.jobs ?? []).map(
              (job) =>
                `    job ${fence(job.name ?? '')}: ${outcomeOf(job.status, job.conclusion)} (jobId ${job.id})`,
            ),
          ]),
        ].join('\n');
      }),

    workflowDispatch: async ({ workflow, branch, inputs = {}, reason }) =>
      guarded('mcp__hub__workflow_dispatch', async () => {
        checkedWorkflow(workflow);
        checkedBranch(branch);
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        // refused now, to the agent, rather than failing in the owner's approval where only they see it
        const tip = await remoteBranchTip(token, project.slug, branch);
        if (tip === null) {
          throw new HubToolError(
            `The branch ${branch} is not on GitHub in ${project.slug}: nothing was started.`,
          );
        }
        const cleanInputs: Record<string, string> = {};
        for (const [name, value] of Object.entries(inputs)) {
          cleanInputs[name] = await scrubOut(value);
        }
        const names = Object.keys(cleanInputs);
        const fields = requestFields(project, 'workflowDispatch', {
          name: `Start the workflow ${workflow} on ${branch} in ${project.slug}`,
          branch,
          // the workflow file run is the branch's at this commit: an approval is refused once the
          // branch has moved on, so the owner never approves code they were not shown
          commit: tip,
          workflow,
          inputs: cleanInputs,
          sessionId,
          detail: `Starts the GitHub Actions workflow ${workflow} in github.com/${project.slug} on the branch ${branch} at commit ${short(tip)}${names.length === 0 ? '' : ` with the inputs ${names.map((name) => `${name}=${JSON.stringify(cleanInputs[name])}`).join(', ')}`}. The workflow must declare the workflow_dispatch trigger; a run can be a deploy.`,
        });
        return gated(
          project,
          fields,
          proposerReason(reason, `The agent asks to start the workflow ${workflow} on ${branch}.`),
        );
      }),
  };
};
