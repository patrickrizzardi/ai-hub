import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { signalOf } from './contract';
import type { HubOps } from './contract';
import { gatedLead, reasonField, runGitTool } from './git';
import { OWNER_READS } from '../../../../shared/ownerText';
import { RUNS_SHOWN_DEFAULT, WORKFLOW_NAME } from './gitOps';

/*
 * The GitHub tools: pull requests (pr_create, pr_read, pr_list, pr_diff, pr_comment, pr_update,
 * pr_merge), issues (issue_read, issue_list, issue_comment, issue_create) and CI (pr_checks, ci_logs,
 * wait_for_checks, ci_rerun_failed, ci_runs, workflow_dispatch). They reach GitHub's REST API from the hub with the owner's
 * GitHub token (sessions/hubGit.ts, github/client.ts); the agent never holds the token. The
 * repository is always the session's project's own, and the pull request a tool acts on when none
 * is named is the one of the session's own worktree branch, or of the branch the `branch` field names
 * (pr_create, pr_update and the CI tools): any branch pushed to that repository, no worktree needed,
 * the pull request found by its head branch on GitHub. Each is granted by attaching it to the
 * agent (shared/validation/Claude.ts attachedHubTools).
 *
 * wait_for_checks's description names the hub's wait cap, so it is built from the setting in force
 * for the run, as wait_for_agents's is.
 */

export const PR_CREATE_DESCRIPTION = `Open a pull request from a branch into a base branch, with your title and body. The head branch must be on GitHub (git_push, from the worktree that holds it), your own worktree's at its latest commit, and still at that commit when the request runs. A pull request is never opened from the default branch or a protected branch. When the branch already has an open pull request into that base, it is shown and nothing is opened (change it with pr_update); a pull request into another base opens beside it. ${gatedLead('Opening it', 'opening pull requests', false)}`;

export const PR_READ_DESCRIPTION = `Read a pull request: its state, whether GitHub can merge it, its head commit, its body, every review (author, verdict, summary) and the last 20 conversation comments with the comment count. Reviews and comments are read up to 2,000 of each (a count past that says "more than"); comments on lines of code inside a review are not read. Read-only. Its checks are in pr_checks, its changed files in pr_diff.`;

export const PR_COMMENT_DESCRIPTION = `Add a comment to a pull request. It needs no approval, and answers with the comment's address. It cannot edit or delete a comment.`;

export const PR_UPDATE_DESCRIPTION = `Change a pull request's title or body, close or reopen it with state, or take a draft out of draft with readyForReview. Only what you give changes; a call that gives none is refused. It needs no approval, and answers with the pull request as it is then. It cannot change a merged pull request or the base branch (open a new pull request into the other base with pr_create), and it cannot merge (pr_merge does).`;

export const PR_MERGE_DESCRIPTION = `Merge the pull request of your own worktree's branch into its base on GitHub, never another one. A closed pull request is refused, and one merged already is answered as merged. A method the repository does not allow is refused, naming those it does. GitHub refuses a merge its checks or reviews block, and says why. A pull request that moves on to a new commit after you ask is not merged. By default the branch on GitHub is then deleted (deleteBranch: false keeps it), only while it is still at the merged commit. While another pull request is open from the same branch (into another base), the branch on GitHub, your worktree and its local branch are all kept, because deleting the branch would close that pull request; the answer says so. Otherwise your worktree and its local branch are removed once everything in the worktree is in the pull request and your session has no run going (a merge done in your own step, or approved while you run, waits for the run to end); a worktree with other work is kept and marked as needing the owner's attention. ${gatedLead('A merge', 'merges into the base branch', true)}`;

export const ISSUE_READ_DESCRIPTION = `Read an issue: title, state, author, labels, body, and the last 20 comments with the comment count (read up to 2,000; a count past that says "more than"). A pull request's number reads that pull request the same way. Read-only.`;

export const ISSUE_LIST_DESCRIPTION = `List issues, newest first, with number, state, title, labels and comment count. GitHub lists pull requests among issues; they are left out, and the hub reads up to 1,000 entries to fill your limit, so the list can be shorter than limit when pull requests crowd it. Read-only. Read one whole with issue_read.`;

export const ISSUE_COMMENT_DESCRIPTION = `Add a comment to an issue. It needs no approval, and answers with the comment's address. It cannot edit or delete a comment, or close an issue.`;

export const ISSUE_CREATE_DESCRIPTION = `Open an issue with your title, body and labels. ${gatedLead('Opening it', 'opening issues', false)}`;

export const PR_CHECKS_DESCRIPTION = `Show the CI of a pull request at its head commit: every GitHub Actions job, other check run and commit status (the latest per context), up to 2,000 of each, as pass, fail, pending or skipped, with an Actions job's jobId for ci_logs and the number of workflow runs on that commit not yet finished. Read-only.`;

export const CI_LOGS_DESCRIPTION = `Read the log of one GitHub Actions job of a pull request, by the jobId pr_checks shows: the last 300 lines from the start of its failing step, or of the whole log when no step failed. Only the last 2 MB of a log is read. A job that did not run on the pull request's head commit is refused, and so is a log GitHub serves from anywhere but its own log storage. Read-only.`;

export const PR_LIST_DESCRIPTION = `List pull requests, most recently updated first, each with number, state, draft flag, title, author, head and base branch, and whether GitHub says it merges cleanly (no conflicts, CONFLICTS or unknown) beside GitHub's merge state (clean, dirty, behind, blocked, unstable, draft, has_hooks). The answer opens with the open ones that conflict, so "which open pull requests conflict with main?" is one call with base set. The hub reads each open pull request itself, and asks again up to 3 more times, waiting 1, 2 and 3 seconds, for any GitHub had not worked out; one still not worked out is shown as unknown, never guessed. At most 50 are shown; the answer says how many more matched (narrow with base or author). Closed and merged ones show their state and no merge verdict. A call spends GitHub requests from the owner's hourly limit: one per 100 listed (up to 20 pages), one per open pull request shown, one per unknown one per retry. Read-only; it answers within about 10 seconds. Read one whole with pr_read, its changes with pr_diff.`;

export const PR_DIFF_DESCRIPTION = `Show the changed files and diff of a pull request by its number, whoever opened it: its title, state and branches, a summary line per changed file (status, lines added and removed; the first 300 files), then each file's patch as GitHub gives it. A file GitHub gives no patch for (binary, too large, or only renamed) is listed as having none. GitHub holds at most 3,000 files of a pull request; past that the answer says the rest are missing. The cut-off line says how many files were not shown: name paths to see the rest. It needs no worktree. Read-only.`;

export const CI_RUNS_DESCRIPTION = `List the newest GitHub Actions workflow runs on a branch, a pull request's branch or not (the default branch's deploys and scheduled runs, say), newest first: id, workflow name, event, status or conclusion, commit, start time and address, and under each run its jobs with status or conclusion and jobId. It needs no pull request and no worktree. Each run costs one more GitHub request for its jobs. Read-only. It cannot read a job's log (ci_logs reads those of a pull request's runs) or rerun anything.`;

export const WORKFLOW_DISPATCH_DESCRIPTION = `Start a GitHub Actions workflow that declares the workflow_dispatch trigger, on a branch, with optional inputs: for a workflow that never fired or one run by hand (a deploy among them). The branch must exist on GitHub, or the call is refused at once; GitHub refuses a workflow with no workflow_dispatch trigger on that branch, with its reason. GitHub answers a dispatch with no run id, so after the run starts the hub reads GitHub back and names the newest run of that workflow on that branch since the dispatch, saying plainly that another run started at the same moment would look the same, or that none had registered yet; follow it with ci_runs. ${gatedLead('Starting it', 'starting workflow runs', true)}`;

export const waitForChecksDescription = (waitMs: number): string =>
  `Wait until every check of a pull request has finished, then show them as pr_checks does. The hub looks every 15 seconds (every 60 while the owner's token has fewer than 300 GitHub requests left this hour), so one call replaces polling. It answers that every check finished only once no check or workflow run on the head commit is pending, two looks in a row saw the same finished checks, and 30 seconds have passed since the hub last recorded a change to your worktree (a push among them; for a branch you hold no worktree on, since the wait began), so a late-registering job is not missed; when no check has registered by then, it says none did. A wait lasts at most ${Math.round(waitMs / 60_000)} minutes: checks still running or not started by then are shown as they are, and you can wait again. A pause or stop on your session (the owner's, a lead's, or Pause all), or a stop of your step, ends it early with the checks as they are; a wait begun while a pause or stop stands answers at once with one look, so wait again once you are resumed. Read-only.`;

export const CI_RERUN_FAILED_DESCRIPTION = `Ask GitHub to rerun the failed jobs of every finished GitHub Actions run on the head commit of a pull request. It asks for each run in turn; one GitHub refuses does not stop the others, and the answer names the runs GitHub took and, for each refused, why. It needs no approval. Follow the reruns with wait_for_checks. It cannot rerun other checks.`;

const number = z.number().int().positive();

const branchField = (whose: string, left: string): z.ZodOptional<z.ZodString> =>
  z.string().min(1).max(200).optional().describe(`${whose}; ${left}`);

const baseChoice = {
  base: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      'The branch the pull request merges into, to pick among several open from the branch; left out, the only open one',
    ),
};

const ownBranchOrNamed = {
  branch: branchField(
    'The branch whose pull request to act on',
    "left out, your own worktree's branch",
  ),
  ...baseChoice,
};

const prCreate = {
  title: z.string().min(1).max(256).describe('The title'),
  body: z.string().max(60_000).describe(`The body; may be empty. ${OWNER_READS}`),
  base: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "The branch to merge into; left out, the base of the worktree that holds the head branch, else the repository's default branch",
    ),
  draft: z.boolean().optional().describe('true opens it as a draft; left out, ready for review'),
  branch: branchField(
    "The head branch: any branch pushed to the project's repository, wherever it is checked out",
    "left out, your own worktree's branch",
  ),
  reason: reasonField,
};

const prNumber = {
  number: number
    .optional()
    .describe(
      "The pull request's number; left out, your own worktree branch's pull request (refused when you have none). Not together with base",
    ),
  ...baseChoice,
};

const prComment = {
  body: z.string().min(1).max(60_000).describe('The comment, in Markdown'),
  ...prNumber,
};

const prUpdate = {
  title: z.string().min(1).max(256).optional().describe('A new title; left out, kept'),
  body: z.string().max(60_000).optional().describe('A new body; left out, kept; empty clears it'),
  state: z
    .enum(['open', 'closed'])
    .optional()
    .describe('"closed" closes it without merging, "open" reopens it; left out, kept'),
  readyForReview: z
    .literal(true)
    .optional()
    .describe(
      'true takes a draft out of draft (nothing happens to one that is not a draft); left out, kept. A pull request is never turned back into a draft',
    ),
  ...ownBranchOrNamed,
};

const prMerge = {
  ...baseChoice,
  method: z
    .enum(['merge', 'squash', 'rebase'])
    .optional()
    .describe('How to merge; left out, the first of squash, merge, rebase the repository allows'),
  deleteBranch: z.boolean().optional().describe('false keeps the branch on GitHub; left out, true'),
  reason: reasonField,
};

const issueNumber = { number: number.describe("The issue's number") };

const issueList = {
  state: z.enum(['open', 'closed', 'all']).optional().describe('Which issues; left out, "open"'),
  labels: z
    .array(z.string().min(1).max(100))
    .max(20)
    .optional()
    .describe(
      'Only issues that have every one of these labels (none may contain a comma, or the call is refused); left out or empty, any',
    ),
  limit: z.number().int().min(1).max(100).optional().describe('How many to list; left out, 30'),
};

const issueComment = {
  ...issueNumber,
  body: z.string().min(1).max(60_000).describe('The comment, in Markdown'),
};

const issueCreate = {
  title: z.string().min(1).max(256).describe('The title'),
  body: z.string().max(60_000).describe(`The body; may be empty. ${OWNER_READS}`),
  labels: z
    .array(z.string().min(1).max(100))
    .max(20)
    .optional()
    .describe('Label names, sent to GitHub as given; left out or empty, none'),
  reason: reasonField,
};

const ciLogs = {
  jobId: number.describe("The GitHub Actions job's id, from pr_checks"),
  ...ownBranchOrNamed,
};

const prList = {
  state: z
    .enum(['open', 'closed', 'all'])
    .optional()
    .describe('Which pull requests ("closed" includes merged ones); left out, "open"'),
  base: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('Only pull requests into this base branch; left out, any base'),
  author: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'Only pull requests opened by this GitHub login, not case sensitive; left out, anyone',
    ),
};

const prDiff = {
  number: number.describe("The pull request's number"),
  paths: z
    .array(z.string().min(1).max(1000))
    .max(200)
    .optional()
    .describe(
      'Only these files or folders (a folder takes every file under it); left out or empty, every changed file',
    ),
};

const ciRuns = {
  branch: z
    .string()
    .min(1)
    .max(200)
    .describe("The branch whose runs to list: any branch of the project's repository"),
  workflow: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'Only this workflow: its file name such as deploy.yml, or its numeric id; left out, every workflow',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe(`How many runs; left out, ${RUNS_SHOWN_DEFAULT}`),
};

const workflowDispatch = {
  workflow: z
    .string()
    .min(1)
    .max(100)
    .regex(WORKFLOW_NAME)
    .describe(
      'The workflow: its file name in .github/workflows such as deploy.yml, or its numeric id (letters, digits and . _ - only)',
    ),
  branch: z
    .string()
    .min(1)
    .max(200)
    .describe(
      "The branch to run it on: any branch pushed to the project's repository, the default branch included",
    ),
  inputs: z
    .record(z.string().min(1).max(100), z.string().max(2000))
    .refine((inputs) => Object.keys(inputs).length <= 25, 'At most 25 inputs')
    .optional()
    .describe(
      "The workflow's inputs by name; left out, none (GitHub then uses each input's own default)",
    ),
  reason: reasonField,
};

const readOnly = { annotations: { readOnlyHint: true } };

export const prCreateTool = (ops: HubOps): ReturnType<typeof tool<typeof prCreate>> =>
  tool('pr_create', PR_CREATE_DESCRIPTION, prCreate, async (input) =>
    runGitTool('Pull request not opened')(async () => ops.git.prCreate(input)),
  );

export const prReadTool = (ops: HubOps): ReturnType<typeof tool<typeof prNumber>> =>
  tool(
    'pr_read',
    PR_READ_DESCRIPTION,
    prNumber,
    async (input) => runGitTool('Pull request not read')(async () => ops.git.prRead(input)),
    readOnly,
  );

export const prCommentTool = (ops: HubOps): ReturnType<typeof tool<typeof prComment>> =>
  tool('pr_comment', PR_COMMENT_DESCRIPTION, prComment, async (input) =>
    runGitTool('Comment not added')(async () => ops.git.prComment(input)),
  );

export const prUpdateTool = (ops: HubOps): ReturnType<typeof tool<typeof prUpdate>> =>
  tool('pr_update', PR_UPDATE_DESCRIPTION, prUpdate, async (input) =>
    runGitTool('Pull request not changed')(async () => ops.git.prUpdate(input)),
  );

export const prMergeTool = (ops: HubOps): ReturnType<typeof tool<typeof prMerge>> =>
  tool('pr_merge', PR_MERGE_DESCRIPTION, prMerge, async (input) =>
    runGitTool('Merge refused')(async () => ops.git.prMerge(input)),
  );

export const issueReadTool = (ops: HubOps): ReturnType<typeof tool<typeof issueNumber>> =>
  tool(
    'issue_read',
    ISSUE_READ_DESCRIPTION,
    issueNumber,
    async (input) => runGitTool('Issue not read')(async () => ops.git.issueRead(input)),
    readOnly,
  );

export const issueListTool = (ops: HubOps): ReturnType<typeof tool<typeof issueList>> =>
  tool(
    'issue_list',
    ISSUE_LIST_DESCRIPTION,
    issueList,
    async (input) => runGitTool('Issues not listed')(async () => ops.git.issueList(input)),
    readOnly,
  );

export const issueCommentTool = (ops: HubOps): ReturnType<typeof tool<typeof issueComment>> =>
  tool('issue_comment', ISSUE_COMMENT_DESCRIPTION, issueComment, async (input) =>
    runGitTool('Comment not added')(async () => ops.git.issueComment(input)),
  );

export const issueCreateTool = (ops: HubOps): ReturnType<typeof tool<typeof issueCreate>> =>
  tool('issue_create', ISSUE_CREATE_DESCRIPTION, issueCreate, async (input) =>
    runGitTool('Issue not opened')(async () => ops.git.issueCreate(input)),
  );

export const prChecksTool = (ops: HubOps): ReturnType<typeof tool<typeof ownBranchOrNamed>> =>
  tool(
    'pr_checks',
    PR_CHECKS_DESCRIPTION,
    ownBranchOrNamed,
    async (input) => runGitTool('Checks not read')(async () => ops.git.checks(input)),
    readOnly,
  );

export const ciLogsTool = (ops: HubOps): ReturnType<typeof tool<typeof ciLogs>> =>
  tool(
    'ci_logs',
    CI_LOGS_DESCRIPTION,
    ciLogs,
    async (input) => runGitTool('Log not read')(async () => ops.git.ciLogs(input)),
    readOnly,
  );

export const waitForChecksTool = (
  ops: HubOps,
  waitMs: number,
): ReturnType<typeof tool<typeof ownBranchOrNamed>> =>
  tool(
    'wait_for_checks',
    waitForChecksDescription(waitMs),
    ownBranchOrNamed,
    async (input, extra) =>
      runGitTool('Wait refused')(async () => ops.git.waitForChecks(signalOf(extra), input)),
    readOnly,
  );

export const ciRerunFailedTool = (ops: HubOps): ReturnType<typeof tool<typeof ownBranchOrNamed>> =>
  tool('ci_rerun_failed', CI_RERUN_FAILED_DESCRIPTION, ownBranchOrNamed, async (input) =>
    runGitTool('Rerun refused')(async () => ops.git.ciRerunFailed(input)),
  );

export const prListTool = (ops: HubOps): ReturnType<typeof tool<typeof prList>> =>
  tool(
    'pr_list',
    PR_LIST_DESCRIPTION,
    prList,
    async (input) => runGitTool('Pull requests not listed')(async () => ops.git.prList(input)),
    readOnly,
  );

export const prDiffTool = (ops: HubOps): ReturnType<typeof tool<typeof prDiff>> =>
  tool(
    'pr_diff',
    PR_DIFF_DESCRIPTION,
    prDiff,
    async (input) => runGitTool('Diff not read')(async () => ops.git.prDiff(input)),
    readOnly,
  );

export const ciRunsTool = (ops: HubOps): ReturnType<typeof tool<typeof ciRuns>> =>
  tool(
    'ci_runs',
    CI_RUNS_DESCRIPTION,
    ciRuns,
    async (input) => runGitTool('Runs not read')(async () => ops.git.ciRuns(input)),
    readOnly,
  );

export const workflowDispatchTool = (
  ops: HubOps,
): ReturnType<typeof tool<typeof workflowDispatch>> =>
  tool('workflow_dispatch', WORKFLOW_DISPATCH_DESCRIPTION, workflowDispatch, async (input) =>
    runGitTool('Workflow not started')(async () => ops.git.workflowDispatch(input)),
  );
