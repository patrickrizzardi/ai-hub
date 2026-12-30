import * as v from 'valibot';
import { GithubUrlSchema } from '../../../shared/validation/Project';
import { HubToolError } from '../claude/tools/contract';
import type { GitOps } from '../claude/tools/contract';
import { repoGit } from '../git/repoGit';
import { fencedText } from '../worktrees/errors';
import { assertNotReview, assertPushable, requestFields } from '../worktrees/gated';
import {
  assessLoss,
  createReviewWorktree,
  createWorktree,
  reviewReadyText,
  removeWorktree,
  worktreeReadyText,
} from '../worktrees/lifecycle';
import type { Loss } from '../worktrees/lifecycle';
import { fetchProject, fetchRepo } from '../worktrees/fetch';
import { withProjectLock } from '../worktrees/lock';
import { baseRefOf, gitTokenOf, unpublishedDefault } from '../worktrees/project';
import type { RepoProject } from '../worktrees/project';
import { reconcilePullOf } from '../worktrees/reconcilePulls';
import type Worktree from '../../database/models/Worktree';
import { checkPath, OUTPUT_CAP, pullLine, short, statusLine, TRAILER } from './hubGitContext';
import { untrackedText } from './hubGitUntracked';
import type { Fence, GitContext } from './hubGitContext';
import { syncOps } from './hubGitSync';
import { sandboxCwdOf } from '../sandbox/worktreeMount';

/*
 * The worktree and local git ops (claude/tools/git.ts): making, reading and removing the session's
 * worktree, and status, diff, log, commit, push, sync and the local merge in it, on the hub's
 * hardened git (git/repoGit.ts). Everything that writes the project's repository runs under its
 * lock. They work in a project of either kind (worktrees/project.ts): on GitHub, work is safe once
 * GitHub has it, and sync brings the base in from GitHub; with no GitHub repository, work is safe
 * once it is on the base branch in the hub's repository, sync brings that branch in with no fetch,
 * push refuses, and git_merge lands the branch on it. See hubGit.ts for what every op shares.
 */

export type LocalOps =
  | 'worktreeCreate'
  | 'worktreeStatus'
  | 'worktreeRemove'
  | 'status'
  | 'diff'
  | 'log'
  | 'commit'
  | 'push'
  | 'sync'
  | 'merge'
  | 'attachGithub';

const commits = (count: number): string => `${count} ${count === 1 ? 'commit' : 'commits'}`;

/*
 * What the worktree holds that is not kept elsewhere, its project fetched first when GitHub can be
 * asked (worktrees/fetch.ts fetchProject), so work counts as pushed only when GitHub has it now;
 * when it cannot (no token, a failed fetch, logged there) the last fetch stands, and a removal
 * fetches and judges again itself. A project with no GitHub repository needs no fetch.
 */
const lossNow = async (userId: number, row: Worktree): Promise<Loss> => {
  await fetchProject(userId, row.projectId);
  return assessLoss(row);
};

// What a new worktree started from, when that is worth saying.
const startText = (project: RepoProject, row: Worktree): string => {
  if (project.github === null) {
    return ` (at commit ${short(row.startSha)}; a branch already in the hub's repository is checked out as it is, so git_log shows any commits it had)`;
  }
  return row.pushedSha === null
    ? ''
    : ` (the branch already existed on GitHub; the worktree starts at its commit ${short(row.pushedSha)})`;
};

const headLine = (
  project: RepoProject,
  row: Worktree,
  { head, unpushed }: { head: string | null; unpushed: number },
): string => {
  if (row.reviewPull !== null) {
    return `HEAD: ${short(head)}; the pull request's head was ${short(row.startSha)}; commits beyond it are yours, kept only in this worktree`;
  }
  const kept = `${commits(unpushed)} ${keptWhere(project, row)}`;
  return project.github === null
    ? `HEAD: ${short(head)}; ${kept}`
    : `HEAD: ${short(head)}; last pushed: ${short(row.pushedSha)}; ${kept}`;
};

// Where a branch's commits must be to count as safe, in an answer's words.
const keptWhere = (project: RepoProject, row: Worktree): string =>
  project.github === null
    ? `not merged into ${row.baseBranch}`
    : 'not on GitHub (as of the last fetch)';

/*
 * git_attach_github: a request to give the session's project, which has no GitHub repository, the
 * one the agent names. Checked here so a request the approval could only refuse is not filed, and
 * always submitted to the owner's Inbox, whatever the project's approval switches, since it changes
 * where the project's code goes; the approval does the attach (projects/attach.ts), checking all of
 * it again.
 */
const attachOps = (ctx: GitContext): Pick<GitOps, 'attachGithub'> => {
  const { sessionId, guarded, anyProjectOf, proposerReason, submitted } = ctx;
  return {
    attachGithub: async ({ url, reason }) =>
      guarded('mcp__hub__git_attach_github', async () => {
        const project = await anyProjectOf();
        const parsed = v.safeParse(GithubUrlSchema, url.trim());
        if (!parsed.success) {
          throw new HubToolError(
            'That is not a GitHub repository address the hub takes: give https://github.com/<owner>/<repo>, optionally ending in .git, with no user name, token, port, query, other path or other host.',
          );
        }
        const githubUrl = parsed.output;
        const slug = githubUrl.replace(/^https:\/\/github\.com\//, '');
        if (project.github !== null) {
          if (project.github.slug === slug) {
            return `The project ${project.name} is on ${githubUrl} already; nothing to attach.`;
          }
          throw new HubToolError(
            `The project ${project.name} is already on GitHub at https://github.com/${project.github.slug}. The hub does not move a project to another repository or take one away.`,
          );
        }
        if (!project.hubCheckout) {
          throw new HubToolError(
            `The project ${project.name} has not been moved onto the hub's own repository yet, so no GitHub repository can be attached to it. The owner has to run the workspace conversion first.`,
          );
        }
        const fields = requestFields(project, 'attachGithub', {
          name: `Attach github.com/${slug} to ${project.name}`,
          githubUrl,
          sessionId,
          detail: `Gives ${project.name}, which has no GitHub repository, the repository github.com/${slug}. The hub fetches it with the owner's GitHub token and compares GitHub's default branch with the project's own: if GitHub's repository is empty, nothing moves and the first approved git_push publishes the project's default branch there; if GitHub's default branch already holds every commit of the project's, the shared folder moves to it. Anything else (GitHub behind the project, the two gone separate ways, or no commit in common) is refused, changing nothing, and the request stays pending. It pushes nothing, merges nothing and rewrites no commit; existing worktrees keep their branches. Once attached, the project's work lands through git_push, pr_create and pr_merge, and git_merge is refused there; it cannot be moved to another repository or detached afterwards.`,
        });
        return submitted(
          fields,
          proposerReason(
            reason,
            `The agent asks to put ${project.name} on GitHub at github.com/${slug}.`,
          ),
        );
      }),
  };
};

// git_merge (a project with no GitHub repository); see the header.
const mergeOps = (ctx: GitContext): Pick<GitOps, 'merge'> => {
  const { sessionId, guarded, anyWorktreeOf, proposerReason, gated } = ctx;
  return {
    merge: async ({ reason }) =>
      guarded('mcp__hub__git_merge', async () => {
        const { project, row, repoDir } = await anyWorktreeOf();
        assertNotReview(row, 'git_merge');
        if (project.github !== null) {
          throw new HubToolError(
            `The project ${project.name} is on GitHub: its work lands through a pull request. Push your branch (git_push), open one (pr_create) and merge it (pr_merge).`,
          );
        }
        const state = await repoGit.status(repoDir, row.path);
        if (state.head === null) {
          throw new HubToolError(`The branch ${row.branch} has no commit to merge.`);
        }
        if (state.merging) {
          throw new HubToolError(
            'A merge from git_sync is in progress in your worktree: finish it with git_commit, or back out with git_sync abort: true, then ask again.',
          );
        }
        const { unpushed } = await assessLoss(row);
        if (unpushed === 0) {
          return `${row.baseBranch} already has every commit of ${row.branch} up to ${short(state.head)}: nothing to merge.`;
        }
        const left = state.entries.length;
        const fields = requestFields(project, 'localMerge', {
          name: `Merge ${row.branch} into ${row.baseBranch} in ${project.name}`,
          worktreeId: row.id,
          branch: row.branch,
          commit: state.head,
          base: row.baseBranch,
          sessionId,
          detail: `Merges ${commits(unpushed)} of ${row.branch}, up to ${short(state.head)}, into ${row.baseBranch} in the hub's repository for ${project.name} (a fast-forward when it can, else a merge commit), then moves the project's shared folder to it.${left === 0 ? '' : ` The worktree also holds ${left} uncommitted ${left === 1 ? 'change' : 'changes'}, which stay out of the merge.`} If the branch has moved on by the time this is approved, the approval is refused and the request stays pending.`,
        });
        return gated(
          project,
          fields,
          proposerReason(
            reason,
            `The agent asks to merge its branch ${row.branch} into ${row.baseBranch}.`,
          ),
        );
      }),
  };
};

/*
 * git_diff base reads GitHub's branches as the hub last fetched them, so in a project on GitHub it
 * fetches first, under the project's lock like git_sync's fetch (it only writes refs/remotes/origin/*,
 * so no worktree's files or local branches are touched). A failed fetch refuses the diff rather than
 * diffing an old base without saying so. O(1) GitHub fetch of every branch.
 */
const freshBase = async (
  userId: number,
  project: RepoProject,
  row: Worktree,
  fence: Fence,
): Promise<void> => {
  if (project.github === null) return;
  const token = await gitTokenOf(userId);
  try {
    await withProjectLock(row.projectId, async () => fetchRepo(project, token));
  } catch (error) {
    const why = fencedText(error, fence);
    if (why === null) throw error;
    throw new HubToolError(
      `The diff was not run: fetching ${row.baseBranch} from GitHub failed, so the base could be out of date. ${why}`,
    );
  }
};

export const localGitOps = (ctx: GitContext): Pick<GitOps, LocalOps> => {
  const {
    userId,
    sessionId,
    guarded,
    anyProjectOf,
    anyWorktreeOf,
    worktreeOf,
    identity,
    proposerReason,
    gated,
    moveSoon,
    scrubOut,
  } = ctx;
  return {
    ...mergeOps(ctx),
    ...syncOps(ctx),
    ...attachOps(ctx),
    worktreeCreate: async ({ branch, base, pull }) =>
      guarded('mcp__hub__worktree_create', async () => {
        const project = await anyProjectOf();
        if (pull !== undefined) {
          if (branch !== undefined || base !== undefined) {
            throw new HubToolError(
              "pull is for checking out a pull request to review: leave branch and base out, the hub names the branch review/pr-<number> and takes the pull request's own base.",
            );
          }
          const review = await createReviewWorktree({
            userId,
            sessionId,
            project,
            pullNumber: pull,
          });
          moveSoon(`${reviewReadyText(review)} Carry on with your task there.`);
          return [
            `Created your read-only review worktree of pull request #${pull} on branch ${review.branch}, at the pull request's head commit ${short(review.startSha)}, at ${sandboxCwdOf(review.path)}.`,
            'Commit fixes there if you want them kept while you work; nothing in it can be pushed, turned into a pull request or merged, and it goes when you worktree_remove it. Report your findings or a patch instead.',
            'The hub now stops this step and starts your next one inside the worktree, with a message saying so; nothing you do in this step reaches the worktree, so end it now.',
            'The worktree has no installed dependencies: run the project install there before you build or test.',
          ].join(' ');
        }
        if (branch === undefined) {
          throw new HubToolError('worktree_create needs either branch or pull.');
        }
        const row = await createWorktree({ userId, sessionId, project, branch, base });
        // a project kept on the hub's own default branch says why, with what the owner can do;
        // read before the move is set going, which must not fire before this answer is returned
        const held = await unpublishedDefault(project);
        moveSoon(`${worktreeReadyText(project, row)} Carry on with your task there.`);
        const picked = startText(project, row);
        return [
          `Created your worktree on branch ${row.branch} from ${row.baseBranch}${picked}, at ${sandboxCwdOf(row.path)}.`,
          'The hub now stops this step and starts your next one inside the worktree, with a message saying so; nothing you do in this step reaches the worktree, so end it now.',
          'The worktree has no installed dependencies: run the project install there before you build or test.',
          ...(held?.refusal === undefined || held.refusal === null
            ? []
            : [`It starts from the hub's own ${held.branch}, not GitHub's: ${held.refusal}`]),
        ].join(' ');
      }),

    worktreeStatus: async () =>
      guarded('mcp__hub__worktree_status', async (fence) => {
        const { project, row, repoDir } = await anyWorktreeOf();
        const state = await repoGit.status(repoDir, row.path);
        const { unpushed } = await assessLoss(row);
        const base = await repoGit.aheadBehind(
          repoDir,
          row.path,
          await baseRefOf(project, row.baseBranch),
        );
        const { github } = project;
        let pullText = 'Pull request: none recorded';
        if (row.reviewPull !== null) {
          pullText = `Review: read-only worktree of pull request #${row.reviewPull}; nothing in it is pushed, opened as a pull request or merged`;
        } else if (github === null) {
          pullText = `Pull request: none; this project has no GitHub repository, and git_merge lands the branch on ${row.baseBranch}${row.mergedAt === null ? '' : ' (it was merged before)'}`;
        } else {
          try {
            const token = await gitTokenOf(userId);
            const pull = await reconcilePullOf(
              { token, project: { userId: project.userId, id: project.id, slug: github.slug } },
              row,
            );
            pullText =
              pull === null ? 'Pull request: none yet' : `Pull request: ${pullLine(pull, fence)}`;
          } catch (error) {
            const why = fencedText(error, fence);
            if (why === null) {
              console.error(`Reading the pull request of worktree ${row.id} failed`, error);
            }
            pullText = `Pull request: could not be read (${why ?? 'the hub could not read it'})`;
          }
        }
        const where =
          github === null ? "in the hub's repository" : 'on GitHub (as of the last fetch)';
        return [
          `Worktree ${sandboxCwdOf(row.path)}`,
          `Project: ${project.name} (${github === null ? 'no GitHub repository' : github.slug}); branch ${row.branch}, base ${row.baseBranch}; status ${row.status}${row.attention === null ? '' : ` (${row.attention})`}`,
          headLine(project, row, { head: state.head, unpushed }),
          base === null
            ? `Base ${row.baseBranch}: not known ${where}`
            : `Against ${row.baseBranch} ${where}: ${base.ahead} ahead, ${base.behind} behind`,
          state.entries.length === 0
            ? 'Working tree: clean'
            : `Working tree: ${state.entries.length} uncommitted ${state.entries.length === 1 ? 'change' : 'changes'}${state.merging ? ', a merge in progress' : ''}`,
          ...state.entries.slice(0, 50).map(statusLine(fence)),
          pullText,
        ].join('\n');
      }),

    worktreeRemove: async ({ reason }) =>
      guarded('mcp__hub__worktree_remove', async () => {
        const { project, row } = await anyWorktreeOf();
        const loss = await lossNow(userId, row);
        const { lost } = loss;
        if (lost === null) {
          // removeWorktree reads the worktree again under the lock and refuses if it changed
          await removeWorktree(row, 'removed');
          moveSoon(
            `Your worktree on branch ${row.branch} was removed, so this session now works in the project's shared folder, which is read-only: create a worktree (worktree_create) before you change any file.`,
          );
          return `Removed your worktree on branch ${row.branch}: it was clean and everything in it is ${project.github === null ? `on ${row.baseBranch}` : 'on GitHub'}. The hub now stops this step and starts your next one in the project's shared folder, which is read-only; end this step now.`;
        }
        const fields = requestFields(project, 'worktreeRemove', {
          name: `Remove the worktree on ${row.branch} in ${project.name}`,
          worktreeId: row.id,
          branch: row.branch,
          commit: loss.head,
          sessionId,
          lossToken: loss.fingerprint,
          detail: `Removes the worktree on branch ${row.branch} and its local branch, throwing away ${lost}. If anything in it has changed by the time this is approved, or the session has a run going then, the approval is refused and the request stays pending.`,
        });
        return gated(
          project,
          fields,
          proposerReason(
            reason,
            `The agent asks to remove its worktree although it holds ${lost}.`,
          ),
        );
      }),

    status: async () =>
      guarded('mcp__hub__git_status', async (fence) => {
        const { project, row, repoDir } = await anyWorktreeOf();
        const state = await repoGit.status(repoDir, row.path);
        const { unpushed } = await assessLoss(row);
        return [
          `On branch ${row.branch} at ${short(state.head)}; ${commits(unpushed)} ${keptWhere(project, row)}.`,
          ...(state.merging
            ? [
                'A merge from git_sync is in progress: resolve the conflicted files, then git_commit them to finish it, or git_sync with abort to back out.',
              ]
            : []),
          state.entries.length === 0 ? 'Nothing to commit: the working tree is clean.' : 'Changes:',
          ...state.entries.map(statusLine(fence)),
        ].join('\n');
      }),

    diff: async ({ mode, paths = [] }) =>
      guarded('mcp__hub__git_diff', async (fence) => {
        const { project, row, repoDir } = await anyWorktreeOf();
        const checked = paths.map(checkPath);
        if (mode === 'base') await freshBase(userId, project, row, fence);
        const { text, truncated } = await repoGit.diff(repoDir, row.path, {
          mode,
          baseRef: await baseRefOf(project, row.baseBranch),
          paths: checked,
          cap: OUTPUT_CAP,
        });
        if (text.trim() === '') {
          const none = {
            unstaged:
              'No unstaged changes to tracked files. New files show in git_status, not here.',
            staged: 'Nothing is staged.',
            base: `No committed changes on ${row.branch} since it left ${row.baseBranch}.`,
          };
          return none[mode];
        }
        return truncated
          ? `${text}\n[cut off: the diff was longer than ${OUTPUT_CAP} bytes; name paths to see the rest]`
          : text;
      }),

    log: async ({ limit = 20, bodies = false }) =>
      guarded('mcp__hub__git_log', async (fence) => {
        const { project, row, repoDir } = await anyWorktreeOf();
        const entries = await repoGit.log(repoDir, row.path, Math.min(limit, 100), { bodies });
        const { unpushed } = await assessLoss(row);
        if (entries.length === 0) return `The branch ${row.branch} has no commits yet.`;
        return [
          `The last ${entries.length} commits of ${row.branch}, newest first; ${unpushed} of the branch's commits are ${project.github === null ? `not merged into ${row.baseBranch} yet` : 'not on GitHub yet'}.`,
          ...entries.flatMap(({ sha, author, date, subject, body }) => [
            `${short(sha)} ${date} ${fence(author)}: ${fence(subject)}`,
            ...(body === '' ? [] : [fence(body)]),
          ]),
        ].join('\n');
      }),

    commit: async ({ message, paths = [], trailers = [], leaveUntrackedOut = false }) =>
      guarded('mcp__hub__git_commit', async (fence) => {
        const { project, row, repoDir } = await anyWorktreeOf();
        const checked = paths.map(checkPath);
        if (message.trim() === '') {
          throw new HubToolError('The commit message is empty: write what the commit does.');
        }
        if ([message, ...trailers].some((text) => text.includes('\0'))) {
          throw new HubToolError('A commit message or trailer cannot hold a NUL character.');
        }
        const bad = trailers.find((trailer) => !TRAILER.test(trailer));
        if (bad !== undefined) {
          throw new HubToolError(
            `The trailer ${JSON.stringify(bad)} is not "Key: value" on one line: a key of a letter then up to 59 letters, digits or dashes, then ": " and a value of 1 to 500 characters.`,
          );
        }
        const by = await identity();
        return withProjectLock(row.projectId, async () => {
          const state = await repoGit.status(repoDir, row.path);
          // a merge's conflicted files must have their markers resolved before they are staged
          const conflicted = state.entries
            .filter((entry) => entry.conflicted)
            .map((entry) => entry.path);
          // a conflicted file counts as named when it or any folder above it is named
          const named = (path: string): boolean =>
            checked.some((one) => path === one || path.startsWith(`${one.replace(/\/+$/, '')}/`));
          const staging = checked.length === 0 ? conflicted : conflicted.filter(named);
          const leftOut = state.entries
            .filter((entry) => entry.index === '?' && !named(entry.path))
            .map((entry) => entry.path);
          if (leftOut.length > 0 && !leaveUntrackedOut) {
            throw new HubToolError(
              `Nothing was committed: ${untrackedText(leftOut, fence)}. Name the files that belong in this commit in paths, or set leaveUntrackedOut to true to commit without them.`,
            );
          }
          const [marked] = await repoGit.markersIn(row.path, staging);
          if (marked !== undefined) {
            throw new HubToolError(
              `${fence(marked)} still has conflict markers (<<<<<<< or >>>>>>>). Resolve them, then commit again.`,
            );
          }
          // the message and trailers go to GitHub with the commit: the user's secret values come out
          const sha = await repoGit.commit(repoDir, row.path, {
            message: await scrubOut(message),
            paths: checked,
            trailers: await Promise.all(trailers.map(scrubOut)),
            by,
          });
          const left = (await repoGit.status(repoDir, row.path)).entries.length;
          const next =
            project.github === null
              ? `It is on your branch only until git_merge lands it on ${row.baseBranch}.`
              : 'It is local until you push it (git_push).';
          const leftOutText =
            leftOut.length === 0 ? '' : ` Left out: ${untrackedText(leftOut, fence)}.`;
          return `Committed ${short(sha)} on ${row.branch} as ${by.name} <${by.email}>${state.merging ? ', finishing the merge' : ''}. ${left === 0 ? 'The working tree is clean.' : `${left} changes are still uncommitted.`}${leftOutText} ${next}`;
        });
      }),

    push: async ({ reason }) =>
      guarded('mcp__hub__git_push', async () => {
        const { project, row, repoDir } = await worktreeOf();
        assertNotReview(row, 'git_push');
        const token = await gitTokenOf(userId);
        await assertPushable(token, project, row.branch);
        const { head } = await repoGit.status(repoDir, row.path);
        if (head === null) {
          throw new HubToolError(`The branch ${row.branch} has no commit to push.`);
        }
        const { unpushed: count } = await lossNow(userId, row);
        if ((await repoGit.remoteTip(repoDir, row.branch)) === head) {
          return `The branch ${row.branch} on GitHub is already at ${short(head)}: nothing to push.`;
        }
        // a GitHub repository still empty gets the hub's own default branch first (gated.ts push);
        // one that gained history unrelated to it, or gone separate ways from it, gets nothing
        const held = await unpublishedDefault(project);
        if (held?.refusal !== undefined && held.refusal !== null) {
          throw new HubToolError(held.refusal);
        }
        const publish = held?.branch ?? null;
        const published =
          publish === null ? null : await repoGit.tipOf(repoDir, `refs/heads/${publish}`);
        const first =
          publish === null || published === null
            ? ''
            : ` First it publishes ${publish} (${commits(await repoGit.countNotIn(repoDir, published, []))}, up to ${short(published)}), the hub's own default branch, as the first branch of github.com/${project.slug}, which is empty, so ${publish} becomes its default branch; then it pushes the branch, its ${commits(count)} beyond ${publish}.`;
        const fields = requestFields(project, 'push', {
          name: `Push ${row.branch} to ${project.slug}`,
          worktreeId: row.id,
          branch: row.branch,
          commit: head,
          ...(publish === null ? {} : { base: publish }),
          sessionId,
          detail: `Pushes ${commits(count)}, up to ${short(head)}, to the branch ${row.branch} of github.com/${project.slug}.${first} Never forced: GitHub refuses it if the branch there has commits this one lacks.`,
        });
        return gated(
          project,
          fields,
          proposerReason(reason, `The agent asks to push its branch ${row.branch}.`),
        );
      }),
  };
};
