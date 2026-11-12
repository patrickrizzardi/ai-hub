import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { signalOf } from './contract';
import type { HubOps } from './contract';
import { FENCED, gatedText, ON_GITHUB, OWN_WORKTREE, reasonField, runGitTool, TOKEN } from './git';
import { OWNER_MARKDOWN, OWNER_MARKDOWN_FIELD } from '../../../../shared/ownerText';

/*
 * The GitHub tools: pull requests (pr_create, pr_read, pr_comment, pr_update, pr_merge), issues
 * (issue_read, issue_list, issue_comment, issue_create) and CI (pr_checks, ci_logs,
 * wait_for_checks, ci_rerun_failed). They reach GitHub's REST API from the hub with the owner's
 * GitHub token (sessions/hubGit.ts, github/client.ts); the agent never holds the token. The
 * repository is always the session's project's own, and the pull request a tool acts on when none
 * is named is the one of the session's own worktree branch. Each is granted by attaching it to the
 * agent (shared/validation/Claude.ts attachedHubTools).
 *
 * wait_for_checks's description names the hub's wait cap, so it is built from the setting in force
 * for the run, as wait_for_agents's is.
 */

const OWN_REPO =
  "It works in this session's project's GitHub repository only; no tool takes a repository or address.";

export const PR_CREATE_DESCRIPTION = `Open a pull request from this session's worktree branch into its base branch (or the base you name), with your title and body. The branch must be pushed first, at its latest commit (git_push), and still be there when the request runs; when it already has an open pull request, that one is shown instead and nothing is opened (change it with pr_update). ${OWN_WORKTREE} ${ON_GITHUB} ${TOKEN} ${gatedText('Opening it', 'opening pull requests', false)} The owner's secret values are taken out of what you send before it reaches GitHub. Body: ${OWNER_MARKDOWN} ${FENCED}`;

export const PR_READ_DESCRIPTION = `Read a pull request of the project's repository: its state, whether GitHub can merge it, its head commit, its body, every review (its author, verdict and summary text), and of its conversation comments the count with the last 20 shown. Reviews and comments are read page by page, up to 2,000 of each (a comment count past that says "more than"). Comments made on lines of code inside a review are not read. Left without a number, it reads your worktree branch's own pull request. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} Reading only; it answers at once, at most 60,000 characters. Its checks are in pr_checks. ${FENCED}`;

export const PR_COMMENT_DESCRIPTION = `Add a comment to a pull request of the project's repository: your worktree branch's own when you name no number, else the one you name. It needs no approval and answers at once with the comment's address. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} It cannot edit or delete a comment, and a comment on an issue is issue_comment. The owner's secret values are taken out of what you send before it reaches GitHub. ${FENCED}`;

export const PR_UPDATE_DESCRIPTION = `Change your worktree branch's own pull request: its title or body, or close or reopen it with state. Only what you give changes; a call that gives none of them is refused. It needs no approval and answers at once with the pull request as it is then. It cannot change another branch's pull request, or a merged one; it cannot change the base branch (open a new pull request into the other base with pr_create), and it cannot merge (pr_merge does). ${OWN_WORKTREE} ${ON_GITHUB} ${TOKEN} The owner's secret values are taken out of what you send before it reaches GitHub. ${FENCED}`;

export const PR_MERGE_DESCRIPTION = `Merge your worktree branch's own pull request into its base on GitHub, by squash, merge or rebase as the repository allows (the first of squash, merge, rebase it allows when you name none; a method it does not allow is refused at once, naming those it does). Only the pull request of your own worktree's branch is merged, never another one; a closed one is refused, and one merged already is answered as merged. By default the pull request's branch on GitHub is deleted after the merge (deleteBranch: false keeps it), but only while it is still at the merged commit: a branch someone pushed to since is kept, and the answer says so. When everything in your worktree is in the pull request, the worktree and its local branch are then removed and your session works in the project's shared folder, which is read-only; one with work that is not in it is kept and marked as needing the owner's attention. The worktree is never removed while your session has a run going: a merge done during your own step (when no approval is needed) leaves it in place until that run ends, and the hub's clean-up then removes it, if everything in it is in the pull request; a merge the owner approves while your session is running leaves it the same way. GitHub refuses a merge its checks or reviews block, and says why. A pull request that moves on to a new commit after you ask is not merged. ${OWN_WORKTREE} ${ON_GITHUB} ${TOKEN} ${gatedText('A merge', 'merges into the base branch', true)}`;

export const ISSUE_READ_DESCRIPTION = `Read an issue of the project's repository by its number: title, state, author, labels, body, and its comment count with the last 20 comments shown (comments are read page by page, up to 2,000; a count past that says "more than"). A pull request's number reads that pull request the same way. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} Reading only; it answers at once. ${FENCED}`;

export const ISSUE_LIST_DESCRIPTION = `List issues of the project's repository, newest first, with their numbers, states, titles, labels and comment counts. GitHub lists pull requests among issues; they are left out, and the hub reads up to 1,000 entries to fill your limit, so a list can be shorter than the limit when pull requests crowd it. A label with a comma in it is refused. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} Reading only; it answers at once. Read one whole with issue_read. ${FENCED}`;

export const ISSUE_COMMENT_DESCRIPTION = `Add a comment to an issue of the project's repository by its number. It needs no approval and answers at once with the comment's address. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} It cannot edit, close or delete an issue or a comment. The owner's secret values are taken out of what you send before it reaches GitHub. ${FENCED}`;

export const ISSUE_CREATE_DESCRIPTION = `Open a new issue in the project's repository with your title, body and labels; the labels go to GitHub as you name them, and what GitHub does with one the repository lacks is GitHub's. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} ${gatedText('Opening it', 'opening issues', false)} The owner's secret values are taken out of what you send before it reaches GitHub. Body: ${OWNER_MARKDOWN}`;

export const PR_CHECKS_DESCRIPTION = `Show the CI of your worktree branch's own pull request, for its head commit: every GitHub Actions job, every other check run and every plain commit status (the latest per context), read page by page to the end (up to 2,000 of each), each as pass, fail, pending or skipped, with an Actions job's jobId for ci_logs, and how many workflow runs on that commit have not finished. ${OWN_WORKTREE} ${ON_GITHUB} ${TOKEN} Reading only; it answers at once. To wait for pending checks without spending turns, use wait_for_checks. ${FENCED}`;

export const CI_LOGS_DESCRIPTION = `Read the log of one GitHub Actions job of your worktree branch's own pull request, by the jobId pr_checks shows: from the start of its failing step on, the last 300 lines at most; a job with no failed step gives the last 300 lines of its whole log. Only the last 2 MB of a log are read. What comes back is after GitHub's own masking and the hub's scrubbing of the owner's secret values. A job that did not run on the pull request's head commit is refused, and so is a log GitHub redirects to anywhere but its own log storage over https. ${OWN_WORKTREE} ${ON_GITHUB} ${TOKEN} It needs the token's Actions read permission. Reading only; it answers once the log is read. ${FENCED}`;

export const waitForChecksDescription = (waitMs: number): string =>
  `Wait until every check of your worktree branch's own pull request has finished, then show them as pr_checks does. The hub looks every 15 seconds (every 60 while the owner's token has fewer than 300 GitHub requests left this hour), so this one call replaces polling. It answers that every check finished only once no check and no workflow run on the head commit is pending, two looks in a row saw the same finished checks, and at least 30 seconds have passed since the hub last recorded a change to your worktree (a push among them), so a job that registers late is not missed; when no check has registered by then, it answers that none did. A wait lasts at most ${Math.round(waitMs / 60_000)} minutes; checks still running or not started by then are shown as they are, and you can wait again. When your step is stopped during the wait, it ends early with the checks as they are. ${OWN_WORKTREE} ${ON_GITHUB} ${TOKEN} Reading only. ${FENCED}`;

export const CI_RERUN_FAILED_DESCRIPTION = `Ask GitHub to rerun the failed jobs of every finished GitHub Actions run on your worktree branch's own pull request's head commit. It asks for each run in turn, and one GitHub refuses does not stop the others: the answer names the runs whose reruns GitHub took and, for each one it refused, why. It needs no approval and answers once every run has been asked; follow the reruns with wait_for_checks. It cannot rerun other checks, or another branch's. ${OWN_WORKTREE} ${ON_GITHUB} ${TOKEN} It needs the token's Actions read and write permission. ${FENCED}`;

const number = z.number().int().positive();

const prCreate = {
  title: z.string().min(1).max(256).describe('The title, up to 256 characters'),
  body: z
    .string()
    .max(60_000)
    .describe(`The body, up to 60,000 characters; may be empty. ${OWNER_MARKDOWN_FIELD}`),
  base: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "The branch to merge into, a branch name as worktree_create's branch field takes it (not HEAD; letters, digits and . _ / -, at most 200 characters); left out, your worktree's base branch",
    ),
  draft: z
    .boolean()
    .optional()
    .describe('true opens it as a draft; left out or false, ready for review'),
  reason: reasonField,
};

const prNumber = {
  number: number
    .optional()
    .describe("The pull request's number; left out, your worktree branch's own pull request"),
};

const prComment = {
  body: z.string().min(1).max(60_000).describe('The comment in Markdown, up to 60,000 characters'),
  ...prNumber,
};

const prUpdate = {
  title: z.string().min(1).max(256).optional().describe('A new title; left out, kept'),
  body: z.string().max(60_000).optional().describe('A new body; left out, kept; empty clears it'),
  state: z
    .enum(['open', 'closed'])
    .optional()
    .describe('"closed" closes it without merging, "open" reopens it; left out, kept'),
};

const prMerge = {
  method: z
    .enum(['merge', 'squash', 'rebase'])
    .optional()
    .describe('How to merge; left out, the first of squash, merge, rebase the repository allows'),
  deleteBranch: z
    .boolean()
    .optional()
    .describe(
      'false keeps the branch on GitHub after the merge; left out or true, it is deleted while it is still at the merged commit',
    ),
  reason: reasonField,
};

const issueNumber = { number: number.describe("The issue's number") };

const issueList = {
  state: z
    .enum(['open', 'closed', 'all'])
    .optional()
    .describe('"open" (default), "closed" or "all"'),
  labels: z
    .array(z.string().min(1).max(100))
    .max(20)
    .optional()
    .describe(
      'Only issues that have every one of these labels, up to 20, none with a comma; left out or empty, any',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('How many to list, 1 to 100; left out, 30'),
};

const issueComment = {
  ...issueNumber,
  body: z.string().min(1).max(60_000).describe('The comment in Markdown, up to 60,000 characters'),
};

const issueCreate = {
  title: z.string().min(1).max(256).describe('The title, up to 256 characters'),
  body: z
    .string()
    .max(60_000)
    .describe(`The body, up to 60,000 characters; may be empty. ${OWNER_MARKDOWN_FIELD}`),
  labels: z
    .array(z.string().min(1).max(100))
    .max(20)
    .optional()
    .describe(
      'Up to 20 label names, each up to 100 characters, sent to GitHub as given; left out or empty, none',
    ),
  reason: reasonField,
};

const ciLogs = {
  jobId: number.describe("The GitHub Actions job's id, as pr_checks shows it"),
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

export const prChecksTool = (ops: HubOps): ReturnType<typeof tool<Record<string, never>>> =>
  tool(
    'pr_checks',
    PR_CHECKS_DESCRIPTION,
    {},
    async () => runGitTool('Checks not read')(async () => ops.git.checks()),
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
): ReturnType<typeof tool<Record<string, never>>> =>
  tool(
    'wait_for_checks',
    waitForChecksDescription(waitMs),
    {},
    async (_input, extra) =>
      runGitTool('Wait refused')(async () => ops.git.waitForChecks(signalOf(extra))),
    readOnly,
  );

export const ciRerunFailedTool = (ops: HubOps): ReturnType<typeof tool<Record<string, never>>> =>
  tool('ci_rerun_failed', CI_RERUN_FAILED_DESCRIPTION, {}, async () =>
    runGitTool('Rerun refused')(async () => ops.git.ciRerunFailed()),
  );
