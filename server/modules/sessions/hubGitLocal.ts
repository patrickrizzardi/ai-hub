import { HubToolError } from '../claude/tools/contract';
import type { GitOps } from '../claude/tools/contract';
import { repoGit } from '../git/repoGit';
import { fencedText } from '../worktrees/errors';
import { assertPushable, requestFields } from '../worktrees/gated';
import { assessLoss, createWorktree, removeWorktree } from '../worktrees/lifecycle';
import type { Loss } from '../worktrees/lifecycle';
import { withProjectLock } from '../worktrees/lock';
import { gitTokenOf } from '../worktrees/project';
import type { GitProject } from '../worktrees/project';
import { pullOfWorktree } from '../worktrees/pull';
import type Worktree from '../../database/models/Worktree';
import { repoPath } from '../worktrees/paths';
import { checkPath, OUTPUT_CAP, pullLine, short, statusLine, TRAILER } from './hubGitContext';
import type { GitContext } from './hubGitContext';

const repoPathOf = (row: Worktree): string => repoPath(row.projectId);

/*
 * The worktree and local git ops (claude/tools/git.ts): making, reading and removing the session's
 * worktree, and status, diff, log, commit, push and sync in it, on the hub's hardened git
 * (git/repoGit.ts). Everything that writes the project's repository runs under its lock. See
 * hubGit.ts for what every op shares.
 */

type LocalOps =
  | 'worktreeCreate'
  | 'worktreeStatus'
  | 'worktreeRemove'
  | 'status'
  | 'diff'
  | 'log'
  | 'commit'
  | 'push'
  | 'sync';

const commits = (count: number): string => `${count} ${count === 1 ? 'commit' : 'commits'}`;

/*
 * What the worktree holds that is not on GitHub, the branch fetched first when the token allows,
 * so work counts as pushed only when GitHub has it now. Without a token the last fetch stands.
 */
const lossNow = async (userId: number, project: GitProject, row: Worktree): Promise<Loss> => {
  const token = await gitTokenOf(userId).catch(() => null);
  if (token !== null) {
    await withProjectLock(row.projectId, async () =>
      repoGit.fetch(repoPathOf(row), project.slug, token),
    );
  }
  return assessLoss(row);
};

export const localGitOps = (ctx: GitContext): Pick<GitOps, LocalOps> => {
  const {
    userId,
    sessionId,
    guarded,
    projectOf,
    worktreeOf,
    identity,
    proposerReason,
    gated,
    moveSoon,
    scrubOut,
  } = ctx;
  return {
    worktreeCreate: async ({ branch, base }) =>
      guarded('mcp__hub__worktree_create', async () => {
        const project = await projectOf();
        const row = await createWorktree({ userId, sessionId, project, branch, base });
        const text = `Your worktree on the new branch ${row.branch} (from ${row.baseBranch}) is ready at ${row.path}, and from this message on you work in it: your files there, git status, diff and log read it, and the git tools commit and push it. Its dependencies are not installed: run the project's install (bun install, npm install or the like) before you build or test. Carry on with your task there.`;
        moveSoon(text);
        return [
          `Created your worktree on branch ${row.branch} from ${row.baseBranch}${row.pushedSha === null ? '' : ` (the branch already existed on GitHub; the worktree starts at its commit ${short(row.pushedSha)})`}, at ${row.path}.`,
          'The hub now stops this step and starts your next one inside the worktree, with a message saying so; nothing you do in this step reaches the worktree, so end it now.',
          'The worktree has no installed dependencies: run the project install there before you build or test.',
        ].join(' ');
      }),

    worktreeStatus: async () =>
      guarded('mcp__hub__worktree_status', async (fence) => {
        const { project, row, repoDir } = await worktreeOf();
        const state = await repoGit.status(repoDir, row.path);
        const { unpushed } = await assessLoss(row);
        const base = await repoGit.aheadBehind(
          repoDir,
          row.path,
          `refs/remotes/origin/${row.baseBranch}`,
        );
        let pullText = 'Pull request: none recorded';
        try {
          const token = await gitTokenOf(userId);
          const pull = await pullOfWorktree(token, project.slug, row);
          pullText =
            pull === null ? 'Pull request: none yet' : `Pull request: ${pullLine(pull, fence)}`;
        } catch (error) {
          const why = fencedText(error, fence);
          if (why === null) {
            console.error(`Reading the pull request of worktree ${row.id} failed`, error);
          }
          pullText = `Pull request: could not be read (${why ?? 'the hub could not read it'})`;
        }
        return [
          `Worktree ${row.path}`,
          `Project: ${project.name} (${project.slug}); branch ${row.branch}, base ${row.baseBranch}; status ${row.status}${row.attention === null ? '' : ` (${row.attention})`}`,
          `HEAD: ${short(state.head)}; last pushed: ${short(row.pushedSha)}; ${commits(unpushed)} not on GitHub (as of the last fetch)`,
          base === null
            ? `Base ${row.baseBranch}: not known on GitHub`
            : `Against ${row.baseBranch} on GitHub (as of the last fetch): ${base.ahead} ahead, ${base.behind} behind`,
          state.entries.length === 0
            ? 'Working tree: clean'
            : `Working tree: ${state.entries.length} uncommitted ${state.entries.length === 1 ? 'change' : 'changes'}${state.merging ? ', a merge in progress' : ''}`,
          ...state.entries.slice(0, 50).map(statusLine(fence)),
          pullText,
        ].join('\n');
      }),

    worktreeRemove: async ({ reason }) =>
      guarded('mcp__hub__worktree_remove', async () => {
        const { project, row } = await worktreeOf();
        const loss = await lossNow(userId, project, row);
        const { lost } = loss;
        if (lost === null) {
          // removeWorktree reads the worktree again under the lock and refuses if it changed
          await removeWorktree(row, 'removed');
          moveSoon(
            `Your worktree on branch ${row.branch} was removed, so this session now works in the project's own folder.`,
          );
          return `Removed your worktree on branch ${row.branch}: it was clean and everything in it is on GitHub. The hub now stops this step and starts your next one in the project's own folder; end this step now.`;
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
        const { row, repoDir } = await worktreeOf();
        const state = await repoGit.status(repoDir, row.path);
        const { unpushed } = await assessLoss(row);
        return [
          `On branch ${row.branch} at ${short(state.head)}; ${commits(unpushed)} not on GitHub (as of the last fetch).`,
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
      guarded('mcp__hub__git_diff', async () => {
        const { row, repoDir } = await worktreeOf();
        const checked = paths.map(checkPath);
        const { text, truncated } = await repoGit.diff(repoDir, row.path, {
          mode,
          base: row.baseBranch,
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

    log: async ({ limit = 20 }) =>
      guarded('mcp__hub__git_log', async (fence) => {
        const { row, repoDir } = await worktreeOf();
        const entries = await repoGit.log(repoDir, row.path, Math.min(limit, 100));
        const { unpushed } = await assessLoss(row);
        if (entries.length === 0) return `The branch ${row.branch} has no commits yet.`;
        return [
          `The last ${entries.length} commits of ${row.branch}, newest first; ${unpushed} of the branch's commits are not on GitHub yet.`,
          ...entries.map(
            ({ sha, author, date, subject }) =>
              `${short(sha)} ${date} ${fence(author)}: ${fence(subject)}`,
          ),
        ].join('\n');
      }),

    commit: async ({ message, paths = [], trailers = [] }) =>
      guarded('mcp__hub__git_commit', async (fence) => {
        const { row, repoDir } = await worktreeOf();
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
            `The trailer ${JSON.stringify(bad)} is not "Key: value" on one line (a key of letters, digits and dashes).`,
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
          return `Committed ${short(sha)} on ${row.branch} as ${by.name} <${by.email}>${state.merging ? ', finishing the merge' : ''}. ${left === 0 ? 'The working tree is clean.' : `${left} changes are still uncommitted.`} It is local until you push it (git_push).`;
        });
      }),

    push: async ({ reason }) =>
      guarded('mcp__hub__git_push', async () => {
        const { project, row, repoDir } = await worktreeOf();
        const token = await gitTokenOf(userId);
        await assertPushable(token, project, row.branch);
        const { head } = await repoGit.status(repoDir, row.path);
        if (head === null) {
          throw new HubToolError(`The branch ${row.branch} has no commit to push.`);
        }
        const { unpushed: count } = await lossNow(userId, project, row);
        if ((await repoGit.remoteTip(repoDir, row.branch)) === head) {
          return `The branch ${row.branch} on GitHub is already at ${short(head)}: nothing to push.`;
        }
        const fields = requestFields(project, 'push', {
          name: `Push ${row.branch} to ${project.slug}`,
          worktreeId: row.id,
          branch: row.branch,
          commit: head,
          sessionId,
          detail: `Pushes ${commits(count)}, up to ${short(head)}, to the branch ${row.branch} of github.com/${project.slug}. Never forced: GitHub refuses it if the branch there has commits this one lacks.`,
        });
        return gated(
          project,
          fields,
          proposerReason(reason, `The agent asks to push its branch ${row.branch}.`),
        );
      }),

    sync: async ({ abort = false }) =>
      guarded('mcp__hub__git_sync', async (fence) => {
        const { project, row, repoDir } = await worktreeOf();
        if (abort) {
          return withProjectLock(row.projectId, async () => {
            const state = await repoGit.status(repoDir, row.path);
            if (!state.merging) return 'No merge is in progress; nothing to abort.';
            await repoGit.abortMerge(repoDir, row.path);
            return 'Backed out of the merge: your branch is as it was before git_sync.';
          });
        }
        const token = await gitTokenOf(userId);
        const by = await identity();
        return withProjectLock(row.projectId, async () => {
          const state = await repoGit.status(repoDir, row.path);
          if (state.merging) {
            throw new HubToolError(
              'A merge is already in progress: resolve its conflicts and git_commit, or git_sync with abort: true.',
            );
          }
          if (state.entries.some((entry) => entry.index !== '?')) {
            throw new HubToolError(
              'Your worktree has uncommitted changes to tracked files: commit them (git_commit) or undo them before you sync.',
            );
          }
          await repoGit.fetch(repoDir, project.slug, token);
          const result = await repoGit.merge(repoDir, row.path, row.baseBranch, by);
          if (result.state === 'conflicts') {
            return [
              `Merging ${row.baseBranch} from GitHub into ${row.branch} hit conflicts in ${result.paths.length} ${result.paths.length === 1 ? 'file' : 'files'}; nothing was resolved for you:`,
              ...result.paths.map((path) => `  ${fence(path)}`),
              'Edit each file to resolve the <<<<<<< ======= >>>>>>> sections, then git_commit those paths to finish the merge; or git_sync with abort: true to back out.',
            ].join('\n');
          }
          const how = {
            upToDate: `already has everything on ${row.baseBranch}; nothing changed`,
            fastForward: `was fast-forwarded to ${row.baseBranch}`,
            merged: `now has ${row.baseBranch} merged in, as a merge commit`,
          }[result.state];
          return `Fetched from GitHub. ${row.branch} ${how} (HEAD ${short(result.head)}). It is local until you push it.`;
        });
      }),
  };
};
