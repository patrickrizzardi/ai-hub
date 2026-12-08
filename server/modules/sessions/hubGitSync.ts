import { HubToolError } from '../claude/tools/contract';
import type { GitOps } from '../claude/tools/contract';
import { repoGit } from '../git/repoGit';
import { fetchRepo } from '../worktrees/fetch';
import { withProjectLock } from '../worktrees/lock';
import { gitTokenOf } from '../worktrees/project';
import { refuseSyncBase, syncRefOf } from '../worktrees/syncBase';
import { short } from './hubGitContext';
import type { GitContext } from './hubGitContext';

// git_sync: the branch brought into the session's worktree branch, and the worktree's base
// re-pointed to it when it is another branch than the recorded base (worktrees/syncBase.ts).
export const syncOps = (ctx: GitContext): Pick<GitOps, 'sync'> => {
  const { userId, guarded, anyWorktreeOf, identity } = ctx;
  return {
    sync: async ({ abort = false, base: named }) =>
      guarded('mcp__hub__git_sync', async (fence) => {
        const { project, row, repoDir } = await anyWorktreeOf();
        if (abort) {
          return withProjectLock(row.projectId, async () => {
            const state = await repoGit.status(repoDir, row.path);
            if (!state.merging) return 'No merge is in progress; nothing to abort.';
            await repoGit.abortMerge(repoDir, row.path);
            return 'Backed out of the merge: your branch is as it was before git_sync.';
          });
        }
        const token = project.github === null ? null : await gitTokenOf(userId);
        const by = await identity();
        return withProjectLock(row.projectId, async () => {
          // the row was read before the lock was won: another git_sync of this worktree may have
          // re-pointed its base meanwhile, and the merge and the re-point must start from that
          await row.reload();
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
          if (named !== undefined) await refuseSyncBase(project, row, repoDir, named);
          await fetchRepo(project, token);
          const target = named ?? row.baseBranch;
          const baseRef = await syncRefOf(project, repoDir, target, named !== undefined);
          const result = await repoGit.merge(repoDir, row.path, { base: target, baseRef, by });
          // the merge ran (clean or stopped at conflicts), so the branch is now the worktree's base
          const was = row.baseBranch;
          if (target !== was) await row.update({ baseBranch: target });
          const rebased =
            target === was
              ? ''
              : `Your base changed from ${was} to ${target}: pr_create, git_diff mode base and worktree_status now use ${target}. `;
          const from = project.github === null ? '' : ' from GitHub';
          if (result.state === 'conflicts') {
            return [
              `${rebased}Merging ${target}${from} into ${row.branch} hit conflicts in ${result.paths.length} ${result.paths.length === 1 ? 'file' : 'files'}; nothing was resolved for you:`,
              ...result.paths.map((path) => `  ${fence(path)}`),
              `Edit each file to resolve the <<<<<<< ======= >>>>>>> sections, then git_commit those paths to finish the merge; or git_sync with abort: true to back out${rebased === '' ? '' : ` (your base stays ${target})`}.`,
            ].join('\n');
          }
          const how = {
            upToDate: `already has everything on ${target}; nothing changed`,
            fastForward: `was fast-forwarded to ${target}`,
            merged: `now has ${target} merged in, as a merge commit`,
          }[result.state];
          return project.github === null
            ? `${rebased}${row.branch} ${how} (HEAD ${short(result.head)}). It is on your branch only until git_merge lands it on ${target}.`
            : `${rebased}Fetched from GitHub. ${row.branch} ${how} (HEAD ${short(result.head)}). It is local until you push it.`;
        });
      }),
  };
};
