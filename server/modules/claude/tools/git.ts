import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { RECON_CAPS } from '../../recon/recon';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * The worktree and local git tools: worktree_create, worktree_status, worktree_remove, git_status,
 * git_diff, git_log, git_show, git_read, git_commit, git_push, git_sync and git_merge, and
 * git_attach_github, a request to give a project with no GitHub repository one (sessions/hubGit.ts
 * does the work). The agent runs in a sandbox with no credentials and a read-only view of its
 * repository, and a session with no worktree sees its project's shared folder read-only, so every
 * commit, branch, merge and push is the hub's, run on the hub's hardened git (git/repoGit.ts) in the
 * session's own worktree only. Each tool is granted by attaching it to the agent
 * (shared/validation/Claude.ts attachedHubTools); every call checks the grant again.
 *
 * The descriptions, with the git block (toolGroups/gitBlock.ts) for what the tools share, are
 * everything the calling agent knows about these tools: what each does, what it refuses, when its
 * answer arrives.
 */

/*
 * What says when a gated tool waits for the owner: `asked` names the action, `which` the project's
 * approval switch that decides it (shared/validation/Project.ts gitApprovalKeys), and
 * `waitsByDefault` where a new project's switch starts (DEFAULT_GIT_APPROVALS). What a waiting call
 * answers, the same for every gated tool, is said once in the git block (toolGroups/gitBlock.ts).
 * Exported for the GitHub tools, which gate the same way.
 */
export const gatedLead = (asked: string, which: string, waitsByDefault: boolean): string =>
  `${asked} waits for the owner's approval only while the owner's switch for ${which} is on in this project's git approvals; a new project starts with it ${waitsByDefault ? 'on' : 'off'}.`;

const reasonField = z
  .string()
  .max(2000)
  .optional()
  .describe(
    'Shown to the owner beside the request when it needs approval; left out, the hub writes a one-line reason',
  );

const run =
  (prefix: string) =>
  async (work: () => Promise<string>): Promise<ReturnType<typeof toolText>> => {
    try {
      return toolText(await work());
    } catch (error) {
      return failure(prefix, error);
    }
  };

const branchField = (what: string): z.ZodString => z.string().min(1).max(200).describe(what);

export const WORKTREE_CREATE_DESCRIPTION = `Create this session's git worktree: a branch of the project checked out into a folder of its own, where you work from then on. A branch of that name that already exists on GitHub (or, in a project with no GitHub repository, in the hub's repository) is checked out as it is, to pick up earlier work; a new branch starts at the base branch's latest commit. In a project on GitHub it fetches first. Refused: while this session has a worktree (worktree_remove it first); for the default branch, the base branch or a branch protected on GitHub; for a branch another session's worktree or one of the owner's own worktrees is on; for a name that clashes with an existing branch as a folder of it (git cannot hold both fix and fix/login); on GitHub, for a leftover local branch of that name holding commits not on GitHub; with no GitHub repository, for a base other than its default branch, and for a project the owner has not yet converted to the hub's repository. A project whose GitHub repository is empty (made from it, or given it with git_attach_github) starts worktrees from its own default branch in the hub's repository, so no other base is accepted, until the first git_push publishes that branch; a project made from an empty repository has no commit yet, so the hub first makes one empty commit on main. When it succeeds the hub stops your current step and starts your next one inside the worktree with a message saying so: nothing you do in the current step reaches the worktree, so end the step. The worktree has no installed dependencies: run the project's install there before you build or test. It makes your worktree only: a dispatched agent gets its own, from dispatch_agent's worktree field.`;

export const WORKTREE_STATUS_DESCRIPTION = `Show this session's worktree. Read-only. It lists its folder, branch and base, the commit it is on, how many commits are not kept anywhere else yet (not on GitHub, or, with no GitHub repository, not merged into the base), how far it is ahead of and behind the base (as of the last fetch, which git_sync repeats), its uncommitted changes (the first 50 are listed, after the count), its pull request (none with no GitHub repository), and its status: active, or needsAttention with the reason when the hub wanted to remove it (its pull request merged or its branch landed by git_merge, its branch deleted on GitHub, its session retired and idle for days, its folder found gone, or a removal cut short) but kept it because it holds uncommitted or unsaved work. The hub removes the worktree of a session idle for an hour when it holds nothing unsaved, and leaves one that does, status active, with no warning. When the pull request cannot be read (no token, or GitHub refuses) its line says so and the rest still shows.`;

export const WORKTREE_REMOVE_DESCRIPTION = `Remove this session's worktree: its folder, its local branch and everything in them. The branch on GitHub and any pull request stay; with no GitHub repository, what is merged into the base stays and commits only on the worktree's branch go with it. A worktree that is clean and holds nothing not kept elsewhere (everything on GitHub, or, with no GitHub repository, merged into its base) is removed during the call, and the hub then stops your current step and starts the next. In a project on GitHub it first fetches when the owner has a GitHub token, and again right before it deletes; when GitHub cannot be asked then (no token, or the fetch fails), only a worktree with no uncommitted change and no commit beyond its base is removed, and anything else is refused. One with uncommitted changes, unsaved commits (work on GitHub counts as pushed only while the branch there still has it) or a merge in progress from git_sync would lose that work, so it is not removed at once and the request names exactly what it would throw away. ${gatedLead('Removing it', 'removing a worktree that holds unsaved work', true)} The approval is pinned to exactly that work: if anything in the worktree has changed, or your session has a run going, when the owner approves, the approval is refused and the request stays pending. The hub also removes worktrees by itself, only ones with nothing unsaved and never while their session has a run going: when their pull request is merged or git_merge landed their branch, when their branch is deleted on GitHub, when their session is retired and has been idle for days, and when their session has been idle for an hour.`;

export const GIT_STATUS_DESCRIPTION = `Show the changes in this session's worktree, as git status does. Read-only. It lists the branch and commit, how many commits are not pushed to GitHub (or, with no GitHub repository, not merged into the base), whether a merge from git_sync is waiting to be finished, and each changed path as staged, modified, untracked or conflicted.`;

export const GIT_DIFF_DESCRIPTION = `Show a diff of this session's worktree, with a summary of the files it touches first. Read-only. mode "unstaged" is what changed in tracked files since they were staged or committed; "staged" is what is staged, against the last commit, which is usually nothing, since git_commit stages and commits in one step (during a merge git_sync left, it is what merged cleanly); "base" is everything committed on your branch since it left its base branch. A git_commit with no paths commits what is staged plus every unstaged change to tracked files, so "staged" alone does not show what it would commit: "unstaged" shows the rest. Untracked files are not in a diff; git_status lists them. For mode base, in a project on GitHub it first fetches every branch, so the base is GitHub's current one, and is refused, saying it was not run, when that fetch fails; with no GitHub repository the base is the hub's repository's, with no fetch.`;

export const GIT_LOG_DESCRIPTION = `List the newest commits of the branch this session's worktree is on, newest first: sha, date, author and subject, with how many of the branch's commits are not on GitHub yet (or, with no GitHub repository, not merged into the base). Read-only. Messages that together pass 1 MiB are refused; to see whole bodies in a long list, lower limit.`;

export const GIT_SHOW_DESCRIPTION = `Show one commit of this session's project repository: its sha, author, date, full message, and its diff against its parent (a merge shows the combined diff), with a summary of the files it touches first. Read-only. A commit with no changes under paths says so.`;

export const GIT_READ_DESCRIPTION = `Read a file, or list a folder, of this session's project repository as it is at a branch, tag or commit, so you can see code on another branch (a teammate's, the default branch, a release) without a worktree on it. Read-only. A file answers numbered lines, at most ${RECON_CAPS.lines} lines or ${RECON_CAPS.excerptBytes} bytes at a time, with the file's total line count and the fromLine to send for the next part; a folder lists up to ${RECON_CAPS.entries} entries, subfolders with a trailing /. It reads as recon does, with the same path rules and caps, but at the commit you name; it does not search or return citations. Refused with the reason: a path outside the repository (absolute, or with a backslash or a . or .. segment), the repository root itself, a path that does not exist at that commit, a submodule, and fromLine past the end of the file. A binary file and a symlink (never followed) are reported, not shown.`;

export const GIT_COMMIT_DESCRIPTION = `Commit changes in this session's worktree, locally. It stages the paths you name (new files included) or, with none, every change to files git already tracks (new files are left out unless named), each staged by name, and commits what is staged. It commits under your agent's name with the address agent-<your agent id>@noreply.ai-hub.invalid; no repository hook runs. A nested git repository (a submodule, or any folder holding its own .git) or a .gitmodules change is never committed: naming one, or a commit that would stage one, is refused. Every line of the message is kept as written, a line that starts with # included; only spaces at line ends and extra blank lines are tidied. The owner's secret values are taken out of the message and trailers. During a merge git_sync left with conflicts, committing the conflicted files finishes the merge; one that still holds <<<<<<< or >>>>>>> markers is refused. Refused when nothing you named has a change. The commit stays on your branch until git_push sends it to GitHub, or, with no GitHub repository, git_merge lands it on the default branch.`;

export const GIT_PUSH_DESCRIPTION = `Push this session's worktree branch to the branch of the same name in the project's GitHub repository. It pushes the commit the branch is on when the push runs, which must still be the commit it was on when you asked, and only that branch. Never forced: when the branch on GitHub has commits yours lacks, GitHub refuses the push; run git_sync, then push again. Refused: the repository's default branch or a protected branch (work reaches those through a pull request, pr_create), checked again when the push runs, and a branch with no commit. It cannot delete a branch on GitHub. A branch already at your commit on GitHub is reported with nothing to push. In a project whose GitHub repository is empty (made from it, or given it with git_attach_github), the first push first publishes the project's default branch from the hub's repository as the repository's first branch, so it becomes GitHub's default branch, and then pushes yours; the request says so, and if GitHub's repository has gained any other commit by then, nothing is pushed. That first push always waits for the owner's approval, whatever the project's switches. ${gatedLead('Any other push', 'pushes', false)}`;

export const GIT_SYNC_DESCRIPTION = `Bring the latest of a branch into this session's worktree branch: your base branch, or the branch you name in base. In a project on GitHub the hub first fetches every branch; with no GitHub repository it takes the branch as it is in the hub's repository, with no fetch. Then it fast-forwards your branch when it has no commits of its own, or merges the branch into it as a merge commit under your agent's name; it never rebases. Naming a branch other than your base also makes it your base from then on: pr_create's default base, git_diff mode base and worktree_status's ahead and behind follow it, and the answer says what the base changed from and to. Use it when your base was merged into another branch (a squash merge, say) and your branch must take that branch in, so its pull request shows only your own changes. When the merge hits conflicts it resolves nothing: the conflicted files are left with <<<<<<< ======= >>>>>>> sections and listed in the answer; edit them, then git_commit those paths to finish the merge, or call git_sync with abort: true to back out to where you were (an abort needs no GitHub access). A base changed by that call stays changed after an abort: call git_sync with base set to the old one to change it back. Refused while tracked files have uncommitted changes (commit them first) or a merge is already waiting. Also refused: a base that does not exist, or that is your own branch; a base other than the default branch in a project with no GitHub repository; and a call with base left out when your base branch no longer exists (deleted on GitHub after its pull request was merged, say), in which case the refusal tells you to name a base. The result stays on your branch until git_push sends it to GitHub or, with no GitHub repository, git_merge lands it. Answers once the fetch and merge are done.`;

export const GIT_MERGE_DESCRIPTION = `Merge this session's worktree branch into the project's default branch, in a project with no GitHub repository, whose branches live in the hub's own repository: this is how such a project's work lands, and the project's shared folder shows it once it has. It merges the commit your branch is on when you ask, which must still be the commit it is on when the merge runs: a fast-forward when the default branch has nothing your branch lacks, else a merge commit by the hub (AI Hub <hub@noreply.ai-hub.invalid>); it never rebases or squashes. Uncommitted changes stay out: commit them first (git_commit). Refused: in a project on GitHub (work lands there through git_push, pr_create and pr_merge, and that holds from the moment a project is given a repository with git_attach_github); while a merge from git_sync is waiting to be finished; and a branch with no commit. A branch whose commits are all on the default branch already is answered with nothing to merge. When the default branch has changes that conflict with yours, nothing is merged and the refusal lists the files: bring the default branch in with git_sync, resolve the conflicts there and git_commit them, then ask again. After the merge, as after pr_merge, your worktree and its local branch are removed when everything in it is on the default branch and your session has no run going; a merge done during your own step, or one the owner approves while your session is running, leaves the worktree until that run ends, and the hub's clean-up then removes it, if everything in it is on the default branch. One holding other work (an uncommitted change) is kept and marked as needing the owner's attention. ${gatedLead('A merge', 'merges into the base branch', true)}`;

export const GIT_ATTACH_GITHUB_DESCRIPTION = `Ask the owner to give this session's project, which has no GitHub repository, the GitHub repository you name, so the project works as one made from GitHub from then on. It acts on this session's own project and needs no worktree. Refused at once: a project already on GitHub (naming the repository it is on is answered with nothing to attach; naming another is refused: a project is never moved to another repository or detached), a project not yet moved onto the hub's own repository, and an address the url field does not allow. It always waits for the owner's approval, whatever the project's git approval switches say, since it changes where the project's code goes. On approval the hub fetches the repository with the owner's GitHub token and compares GitHub's default branch with the project's own: an empty GitHub repository changes nothing, and the first approved git_push in the project then publishes the project's default branch there; a GitHub default branch that already holds every commit of the project's moves the project's shared folder to it. A GitHub default branch behind the project's, the two gone separate ways, no commit in common, or a repository the token cannot read is refused, changing nothing. It never pushes, merges or rewrites a commit, and existing worktrees keep their branches. Once attached, the project's work lands through git_push, pr_create and pr_merge, the pr_*, issue_* and CI tools work there, and git_merge is refused.`;

const attach = {
  url: z
    .string()
    .min(1)
    .max(300)
    .describe(
      'The repository: https://github.com/<owner>/<repo>, optionally ending in .git, with no user name, token, port, query, other path or other host',
    ),
  reason: reasonField,
};

const create = {
  branch: branchField('The branch to work on'),
  base: branchField(
    "The branch a new branch starts from and your work is compared against, as it is on GitHub; left out, the repository's default branch",
  ).optional(),
};

const remove = { reason: reasonField };

const diff = {
  mode: z
    .enum(['unstaged', 'staged', 'base'])
    .optional()
    .describe('What to diff; left out, "unstaged"'),
  paths: z
    .array(z.string().min(1).max(1000))
    .max(200)
    .optional()
    .describe('Limit the diff to these paths; left out or empty, every path'),
};

const log = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('How many commits to list; left out, 20'),
  bodies: z
    .boolean()
    .optional()
    .describe(
      "true adds each commit's message body after its subject; left out or false, subjects only",
    ),
};

const show = {
  ref: branchField('The commit to show'),
  paths: z
    .array(z.string().min(1).max(1000))
    .max(200)
    .optional()
    .describe('Limit the diff to these paths; left out or empty, every path'),
};

const read = {
  ref: branchField('The commit to read at'),
  path: z
    .string()
    .min(1)
    .max(1000)
    .describe('A file or folder relative to the repository root, such as server/modules/board'),
  fromLine: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('With a file: the first line to show; left out, 1'),
};

const commit = {
  message: z
    .string()
    .min(1)
    .max(10_000)
    .regex(/\S/, 'The message must have more than whitespace')
    .regex(/^[^\0]*$/, 'The message cannot hold a NUL character')
    .describe('The commit message; its first line is the subject'),
  paths: z
    .array(z.string().min(1).max(1000))
    .max(500)
    .optional()
    .describe(
      'Paths to stage and commit, new files included; left out or empty, every change to tracked files and no new file',
    ),
  trailers: z
    .array(
      z
        .string()
        .min(1)
        .max(560)
        .regex(/^[^\0]*$/, 'A trailer cannot hold a NUL character'),
    )
    .max(10)
    .optional()
    .describe(
      'Trailer lines added at the end of the message, each "Key: value" on one line: a key of a letter then letters, digits and dashes (at most 60 characters) and a value of 1 to 500 characters, such as a co-author line; the hub adds none of its own',
    ),
};

const sync = {
  base: branchField(
    'The branch to bring in; left out, your current base branch, which stays your base',
  ).optional(),
  abort: z
    .boolean()
    .optional()
    .describe(
      'true backs out of a merge git_sync left with conflicts and ignores base; left out or false, fetches and merges',
    ),
};

export const worktreeCreateTool = (ops: HubOps): ReturnType<typeof tool<typeof create>> =>
  tool('worktree_create', WORKTREE_CREATE_DESCRIPTION, create, async (input) =>
    run('Worktree not created')(async () => ops.git.worktreeCreate(input)),
  );

export const worktreeStatusTool = (ops: HubOps): ReturnType<typeof tool<Record<string, never>>> =>
  tool(
    'worktree_status',
    WORKTREE_STATUS_DESCRIPTION,
    {},
    async () => run('Worktree status refused')(async () => ops.git.worktreeStatus()),
    { annotations: { readOnlyHint: true } },
  );

export const worktreeRemoveTool = (ops: HubOps): ReturnType<typeof tool<typeof remove>> =>
  tool('worktree_remove', WORKTREE_REMOVE_DESCRIPTION, remove, async (input) =>
    run('Worktree not removed')(async () => ops.git.worktreeRemove(input)),
  );

export const gitStatusTool = (ops: HubOps): ReturnType<typeof tool<Record<string, never>>> =>
  tool(
    'git_status',
    GIT_STATUS_DESCRIPTION,
    {},
    async () => run('git status refused')(async () => ops.git.status()),
    { annotations: { readOnlyHint: true } },
  );

export const gitDiffTool = (ops: HubOps): ReturnType<typeof tool<typeof diff>> =>
  tool(
    'git_diff',
    GIT_DIFF_DESCRIPTION,
    diff,
    async ({ mode = 'unstaged', paths }) =>
      run('git diff refused')(async () => ops.git.diff({ mode, paths })),
    { annotations: { readOnlyHint: true } },
  );

export const gitLogTool = (ops: HubOps): ReturnType<typeof tool<typeof log>> =>
  tool(
    'git_log',
    GIT_LOG_DESCRIPTION,
    log,
    async (input) => run('git log refused')(async () => ops.git.log(input)),
    { annotations: { readOnlyHint: true } },
  );

export const gitShowTool = (ops: HubOps): ReturnType<typeof tool<typeof show>> =>
  tool(
    'git_show',
    GIT_SHOW_DESCRIPTION,
    show,
    async (input) => run('git show refused')(async () => ops.git.show(input)),
    { annotations: { readOnlyHint: true } },
  );

export const gitReadTool = (ops: HubOps): ReturnType<typeof tool<typeof read>> =>
  tool(
    'git_read',
    GIT_READ_DESCRIPTION,
    read,
    async (input) => run('git read refused')(async () => ops.git.read(input)),
    { annotations: { readOnlyHint: true } },
  );

export const gitCommitTool = (ops: HubOps): ReturnType<typeof tool<typeof commit>> =>
  tool('git_commit', GIT_COMMIT_DESCRIPTION, commit, async (input) =>
    run('Commit refused')(async () => ops.git.commit(input)),
  );

export const gitPushTool = (ops: HubOps): ReturnType<typeof tool<typeof remove>> =>
  tool('git_push', GIT_PUSH_DESCRIPTION, remove, async (input) =>
    run('Push refused')(async () => ops.git.push(input)),
  );

export const gitSyncTool = (ops: HubOps): ReturnType<typeof tool<typeof sync>> =>
  tool('git_sync', GIT_SYNC_DESCRIPTION, sync, async (input) =>
    run('Sync refused')(async () => ops.git.sync(input)),
  );

export const gitMergeTool = (ops: HubOps): ReturnType<typeof tool<typeof remove>> =>
  tool('git_merge', GIT_MERGE_DESCRIPTION, remove, async (input) =>
    run('Merge refused')(async () => ops.git.merge(input)),
  );

export const gitAttachGithubTool = (ops: HubOps): ReturnType<typeof tool<typeof attach>> =>
  tool('git_attach_github', GIT_ATTACH_GITHUB_DESCRIPTION, attach, async (input) =>
    run('Attach refused')(async () => ops.git.attachGithub(input)),
  );

export { reasonField, run as runGitTool };
