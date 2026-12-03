import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { signalOf } from './contract';
import type { HubOps } from './contract';
import { FENCED, gatedText, ON_GITHUB, OWN_WORKTREE, reasonField, runGitTool, TOKEN } from './git';
import { OWNER_MARKDOWN, OWNER_MARKDOWN_FIELD } from '../../../../shared/ownerText';
import { BRANCH_NAME_RULE } from '../../../../shared/validation/Worktree';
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

// What the tools with a `branch` field say about whose branch they act on, in place of OWN_WORKTREE.
const NAMED_BRANCH = `With no branch named it works on this session's own worktree branch. With branch it works on that branch with no worktree needed, wherever the branch is checked out (another session's worktree included) or not at all, but only a branch of this session's project's repository on GitHub: the repository is always that project's own, and no tool takes a repository, remote or address. A pull request is found by its head branch on GitHub, whichever session or worktree opened it.`;

// What the tools that act on "the" pull request of a branch say about a branch with several: a
// branch may have one open pull request per base branch.
const BASE_CHOICE =
  'A branch may have one open pull request per base branch. With one open, that is the one acted on and base is not needed; with several open and no base, the call is refused and names each with its base, so nothing is picked for you; base picks the open one into it, and a base with no open pull request from the branch is refused.';

const OWN_REPO =
  "It works in this session's project's GitHub repository only; no tool takes a repository or address.";

export const PR_CREATE_DESCRIPTION = `Open a pull request from a branch into a base branch, with your title and body. With no branch named, the branch is this session's worktree branch, opened into its base branch (or the base you name). With branch, it is that branch of this project's GitHub repository, wherever it is checked out (another session's worktree included) or not at all, and no worktree of yours is needed; its base is the base of the worktree that holds it, else the repository's default branch, unless you name one. The branch must be pushed first (git_push, from the worktree that holds it), your own worktree's at its latest commit, and still be at that commit when the request runs; when it already has an open pull request into that same base, that one is shown instead and nothing is opened (change it with pr_update); a branch may have one open pull request per base, so a pull request into a different base opens beside it (for example a [main] one and a [development] one from one branch). A pull request is never opened from the repository's default branch or a protected branch. ${ON_GITHUB} ${TOKEN} ${gatedText('Opening it', 'opening pull requests', false)} The owner's secret values are taken out of what you send before it reaches GitHub. Body: ${OWNER_MARKDOWN} ${FENCED}`;

export const PR_READ_DESCRIPTION = `Read a pull request of the project's repository: its state, whether GitHub can merge it, its head commit, its body, every review (its author, verdict and summary text), and of its conversation comments the count with the last 20 shown. Reviews and comments are read page by page, up to 2,000 of each (a comment count past that says "more than"). Comments made on lines of code inside a review are not read. Left without a number, it reads your worktree branch's own pull request. ${BASE_CHOICE} ${OWN_REPO} ${ON_GITHUB} ${TOKEN} Reading only; it answers at once, at most 60,000 characters. Its checks are in pr_checks. ${FENCED}`;

export const PR_COMMENT_DESCRIPTION = `Add a comment to a pull request of the project's repository: your worktree branch's own when you name no number, else the one you name. ${BASE_CHOICE} It needs no approval and answers at once with the comment's address. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} It cannot edit or delete a comment, and a comment on an issue is issue_comment. The owner's secret values are taken out of what you send before it reaches GitHub. ${FENCED}`;

export const PR_UPDATE_DESCRIPTION = `Change a pull request: its title or body, close or reopen it with state, or take a draft out of draft with readyForReview. Only what you give changes; a call that gives none of them is refused. It acts on the pull request of this session's worktree branch, or with branch on the pull request of that branch. It needs no approval and answers at once with the pull request as it is then. It cannot change a merged pull request, it cannot change the base branch (open a new pull request into the other base with pr_create), and it cannot merge (pr_merge does). ${NAMED_BRANCH} ${BASE_CHOICE} ${ON_GITHUB} ${TOKEN} The owner's secret values are taken out of what you send before it reaches GitHub. ${FENCED}`;

export const PR_MERGE_DESCRIPTION = `Merge your worktree branch's own pull request into its base on GitHub, by squash, merge or rebase as the repository allows (the first of squash, merge, rebase it allows when you name none; a method it does not allow is refused at once, naming those it does). Only a pull request of your own worktree's branch is merged, never another one; a closed one is refused, and one merged already is answered as merged. ${BASE_CHOICE} By default the pull request's branch on GitHub is deleted after the merge (deleteBranch: false keeps it), but only while it is still at the merged commit: a branch someone pushed to since is kept, and the answer says so. While another pull request is open from the same branch (into another base), the branch is kept on GitHub even when deleteBranch is left out or true, because deleting it closes that pull request, and your worktree and its local branch are kept too; this is checked when the merge runs, and the answer says it was kept. When everything in your worktree is in the pull request and no other pull request is open from the branch, the worktree and its local branch are then removed and your session works in the project's shared folder, which is read-only; one with work that is not in it is kept and marked as needing the owner's attention. The worktree is never removed while your session has a run going: a merge done during your own step (when no approval is needed) leaves it in place until that run ends, and the hub's clean-up then removes it, if everything in it is in the pull request; a merge the owner approves while your session is running leaves it the same way. GitHub refuses a merge its checks or reviews block, and says why. A pull request that moves on to a new commit after you ask is not merged. ${OWN_WORKTREE} ${ON_GITHUB} ${TOKEN} ${gatedText('A merge', 'merges into the base branch', true)}`;

export const ISSUE_READ_DESCRIPTION = `Read an issue of the project's repository by its number: title, state, author, labels, body, and its comment count with the last 20 comments shown (comments are read page by page, up to 2,000; a count past that says "more than"). A pull request's number reads that pull request the same way. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} Reading only; it answers at once. ${FENCED}`;

export const ISSUE_LIST_DESCRIPTION = `List issues of the project's repository, newest first, with their numbers, states, titles, labels and comment counts. GitHub lists pull requests among issues; they are left out, and the hub reads up to 1,000 entries to fill your limit, so a list can be shorter than the limit when pull requests crowd it. A label with a comma in it is refused. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} Reading only; it answers at once. Read one whole with issue_read. ${FENCED}`;

export const ISSUE_COMMENT_DESCRIPTION = `Add a comment to an issue of the project's repository by its number. It needs no approval and answers at once with the comment's address. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} It cannot edit, close or delete an issue or a comment. The owner's secret values are taken out of what you send before it reaches GitHub. ${FENCED}`;

export const ISSUE_CREATE_DESCRIPTION = `Open a new issue in the project's repository with your title, body and labels; the labels go to GitHub as you name them, and what GitHub does with one the repository lacks is GitHub's. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} ${gatedText('Opening it', 'opening issues', false)} The owner's secret values are taken out of what you send before it reaches GitHub. Body: ${OWNER_MARKDOWN}`;

export const PR_CHECKS_DESCRIPTION = `Show the CI of the pull request of this session's worktree branch (or with branch, of that branch), for its head commit: every GitHub Actions job, every other check run and every plain commit status (the latest per context), read page by page to the end (up to 2,000 of each), each as pass, fail, pending or skipped, with an Actions job's jobId for ci_logs, and how many workflow runs on that commit have not finished. ${NAMED_BRANCH} ${BASE_CHOICE} ${ON_GITHUB} ${TOKEN} Reading only; it answers at once. A verifier session has it with this read-only use, to check a card's pull request by its branch. To wait for pending checks without spending turns, use wait_for_checks. ${FENCED}`;

export const CI_LOGS_DESCRIPTION = `Read the log of one GitHub Actions job of the pull request of this session's worktree branch (or with branch, of that branch), by the jobId pr_checks shows: from the start of its failing step on, the last 300 lines at most; a job with no failed step gives the last 300 lines of its whole log. Only the last 2 MB of a log are read. What comes back is after GitHub's own masking and the hub's scrubbing of the owner's secret values. A job that did not run on the pull request's head commit is refused, and so is a log GitHub redirects to anywhere but its own log storage over https. ${NAMED_BRANCH} ${BASE_CHOICE} ${ON_GITHUB} ${TOKEN} It needs the token's Actions read permission. Reading only; it answers once the log is read. A verifier session has it with this read-only use. ${FENCED}`;

export const PR_LIST_DESCRIPTION = `List pull requests of the project's repository, most recently updated first, each with its number, state, draft flag, title, author, head and base branch, and whether GitHub says it merges cleanly into its base (no conflicts, CONFLICTS, or unknown), with GitHub's own merge state (clean, dirty, behind, blocked, unstable, draft, has_hooks) beside it; the answer opens with the numbers of the open ones that conflict, so "which open pull requests conflict with main?" is one call with base set. GitHub works out whether a pull request merges only when asked, and its list never says: the hub reads each open pull request itself, and asks again, up to 3 more times with waits of 1, 2 and 3 seconds, for any GitHub had not worked out; one still unworked-out after that is shown as unknown and the answer says so, never guessed. At most 50 pull requests are shown (the answer says how many more matched: narrow it with base or author); closed and merged ones show their state and no merge verdict. A call costs one GitHub request per 100 pull requests listed (up to 20 pages), one per open pull request shown, and one per unknown one per retry, of the owner's 5,000 an hour. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} Reading only; it answers at once, within about 10 seconds. Read one whole with pr_read, its changes with pr_diff. ${FENCED}`;

export const PR_DIFF_DESCRIPTION = `Show the changed files and diff of a pull request of the project's repository by its number, whoever opened it and wherever its branch is checked out: its title, state and branches, a summary line per changed file (status, lines added and removed; the first 300 files), then each file's patch as GitHub gives it. A file GitHub gives no patch for (binary, too large, or only renamed) is listed as having none. GitHub holds at most 3,000 files of a pull request; past that the answer says the rest are missing. paths (up to 200, relative to the repository's top folder, no .. and no .git) limits it to those files or folders. The answer is cut off at 60,000 characters, with a line saying how many files were not shown: name paths to see the rest. It needs no worktree; git_diff is for your own worktree. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} Reading only; it answers at once. ${FENCED}`;

export const CI_RUNS_DESCRIPTION = `List the newest GitHub Actions workflow runs on a branch of the project's repository, a pull request's branch or not (the default branch's deploys and scheduled runs, a branch with no pull request), newest first, each with its id, workflow name, event, status or conclusion, commit, start time and address, and under it each of its jobs with its status or conclusion and jobId. workflow (a file name such as deploy.yml, or its numeric id) limits it to that workflow; limit (1 to 20, default ${RUNS_SHOWN_DEFAULT}) is how many runs; each run costs one more GitHub request for its jobs. The branch must be named; it needs no pull request and no worktree. It cannot read a job's log (ci_logs reads those of your pull request's runs) or rerun anything. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} It needs the token's Actions read permission. Reading only; it answers at once. ${FENCED}`;

export const WORKFLOW_DISPATCH_DESCRIPTION = `Start a GitHub Actions workflow that declares the workflow_dispatch trigger, on a branch of the project's repository, with optional inputs: for a workflow that never fired, or one run by hand (a deploy among them). workflow is its file name (such as deploy.yml) or numeric id; the branch must exist on GitHub, or the call is refused at once, naming it. Inputs are sent as strings, up to 25, and the owner's secret values are taken out of them before they reach GitHub. GitHub answers a dispatch with no run id: after it, the hub reads GitHub back and names the newest run of that workflow on that branch since the dispatch, saying plainly that another run started at the same moment would look the same, or that none had registered yet; follow it with ci_runs. A workflow that has no workflow_dispatch trigger on that branch is refused by GitHub, with its reason. ${OWN_REPO} ${ON_GITHUB} ${TOKEN} It needs the token's Actions read and write permission. ${gatedText('Starting it', 'starting workflow runs', true)} ${FENCED}`;

export const waitForChecksDescription = (waitMs: number): string =>
  `Wait until every check of the pull request of this session's worktree branch (or with branch, of that branch) has finished, then show them as pr_checks does. The hub looks every 15 seconds (every 60 while the owner's token has fewer than 300 GitHub requests left this hour), so this one call replaces polling. It answers that every check finished only once no check and no workflow run on the head commit is pending, two looks in a row saw the same finished checks, and at least 30 seconds have passed since the hub last recorded a change to your worktree (a push among them; for a branch you hold no worktree on, since the wait began), so a job that registers late is not missed; when no check has registered by then, it answers that none did. A wait lasts at most ${Math.round(waitMs / 60_000)} minutes; checks still running or not started by then are shown as they are, and you can wait again. When your step is stopped during the wait, it ends early with the checks as they are. A pause or stop on your session (the owner's, a lead's, or Pause all) also ends it at once with the checks as they are and a line saying so, and a wait begun while such a hold stands answers at once with one look at the checks; wait again once you are resumed. ${NAMED_BRANCH} ${BASE_CHOICE} ${ON_GITHUB} ${TOKEN} Reading only. ${FENCED}`;

export const CI_RERUN_FAILED_DESCRIPTION = `Ask GitHub to rerun the failed jobs of every finished GitHub Actions run on the head commit of the pull request of this session's worktree branch (or with branch, of that branch). It asks for each run in turn, and one GitHub refuses does not stop the others: the answer names the runs whose reruns GitHub took and, for each one it refused, why. It needs no approval and answers once every run has been asked; follow the reruns with wait_for_checks. It cannot rerun other checks, or those of another pull request. ${NAMED_BRANCH} ${BASE_CHOICE} ${ON_GITHUB} ${TOKEN} It needs the token's Actions read and write permission. ${FENCED}`;

const number = z.number().int().positive();

// What every tool with a `branch` field says about it; `whose` names what it is the branch of.
const branchField = (whose: string, left: string): z.ZodOptional<z.ZodString> =>
  z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      `${whose}: a branch already pushed to this project's GitHub repository, wherever it is checked out, with no worktree needed (${BRANCH_NAME_RULE}); ${left}`,
    );

// Which of a branch's open pull requests (one per base) a tool acts on.
const baseChoice = {
  base: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      'The branch the pull request merges into, such as main or development: picks the open pull request from the branch into it, and is refused when there is none. Needed only when the branch has several open pull requests; left out with one open, that one is used, and with several open the call is refused, naming each with its base',
    ),
};

const ownBranchOrNamed = {
  branch: branchField(
    'The branch to act on',
    "left out, your own worktree's branch (an error when you have no worktree)",
  ),
  ...baseChoice,
};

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
      "The branch to merge into, a branch name as worktree_create's branch field takes it (not HEAD; letters, digits and . _ / -, at most 200 characters); left out, the base branch of the worktree that holds the head branch, else the repository's default branch",
    ),
  draft: z
    .boolean()
    .optional()
    .describe('true opens it as a draft; left out or false, ready for review'),
  branch: branchField(
    'The head branch of the pull request',
    "left out, your own worktree's branch (an error when you have no worktree)",
  ),
  reason: reasonField,
};

const prNumber = {
  number: number
    .optional()
    .describe(
      "The pull request's number; left out, your worktree branch's own pull request (chosen with base when it has several open). Not together with base",
    ),
  ...baseChoice,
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
  readyForReview: z
    .literal(true)
    .optional()
    .describe(
      'true takes a draft pull request out of draft, ready for review (nothing happens to one that is not a draft); left out, kept. Only true is accepted: a pull request is never turned back into a draft',
    ),
  ...ownBranchOrNamed,
};

const prMerge = {
  ...baseChoice,
  method: z
    .enum(['merge', 'squash', 'rebase'])
    .optional()
    .describe('How to merge; left out, the first of squash, merge, rebase the repository allows'),
  deleteBranch: z
    .boolean()
    .optional()
    .describe(
      'false keeps the branch on GitHub after the merge; left out or true, it is deleted while it is still at the merged commit, except while another pull request is open from the same branch, when it is kept',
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
  ...ownBranchOrNamed,
};

const prList = {
  state: z
    .enum(['open', 'closed', 'all'])
    .optional()
    .describe('"open" (default), "closed" (merged ones included) or "all"'),
  base: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('Only pull requests into this base branch, such as main; left out, any base'),
  author: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'Only pull requests opened by this GitHub login (not case sensitive); left out, anyone',
    ),
};

const prDiff = {
  number: number.describe("The pull request's number"),
  paths: z
    .array(z.string().min(1).max(1000))
    .max(200)
    .optional()
    .describe(
      'Up to 200 paths relative to the repository top folder (no .. and no .git); a folder takes every file under it; left out or empty, every changed file',
    ),
};

const ciRuns = {
  branch: z
    .string()
    .min(1)
    .max(200)
    .describe(
      `The branch whose runs to list: any branch of this project's GitHub repository, with or without a pull request (${BRANCH_NAME_RULE})`,
    ),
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
    .describe(`How many runs to list, 1 to 20; left out, ${RUNS_SHOWN_DEFAULT}`),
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
      `The branch to run it on: a branch already pushed to this project's GitHub repository, the default branch included (${BRANCH_NAME_RULE})`,
    ),
  inputs: z
    .record(z.string().min(1).max(100), z.string().max(2000))
    .refine((inputs) => Object.keys(inputs).length <= 25, 'At most 25 inputs')
    .optional()
    .describe(
      "The workflow's inputs by name, each value a string of up to 2,000 characters, up to 25 inputs; left out, none (GitHub then uses each input's own default)",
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
