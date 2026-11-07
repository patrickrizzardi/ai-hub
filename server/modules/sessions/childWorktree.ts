import Session from '../../database/models/Session';
import { LibraryError } from '../library/errors';
import { shownText } from '../worktrees/errors';
import { createWorktree, worktreeReadyText } from '../worktrees/lifecycle';
import { repoPath } from '../worktrees/paths';
import { repoProjectOf } from '../worktrees/project';
import { worktreeMoveMessage } from './hubMessage';

// The worktree a new session is to start in: its branch, and the base, left out for the default.
export interface ChildWorktree {
  branch: string;
  base?: string | undefined;
}

/*
 * A new session asked to start in a git worktree: the worktree is made for it by the one way a
 * session's is made (worktrees/lifecycle.ts createWorktree, with its refusals and its project lock), once the
 * session's row exists, which the worktree row names, and before anything of the session is
 * published or run, so its first turn runs in the worktree, writable, with the repository mounted
 * read-only beside it, as every later turn does (sessionPlace.ts). A refusal deletes the row again
 * and rejects with the reason, so no session is left behind; its first message ends with what
 * worktree_create would have told it.
 */
export const makeChildWorktree = async (
  { userId, sessionId, projectId }: { userId: number; sessionId: string; projectId: number },
  worktree: ChildWorktree,
): Promise<{ cwd: string; gitDir: string; note: string }> => {
  try {
    const project = await repoProjectOf(userId, projectId);
    const row = await createWorktree({
      userId,
      sessionId,
      project,
      branch: worktree.branch,
      base: worktree.base,
    });
    return {
      cwd: row.path,
      gitDir: repoPath(row.projectId),
      note: worktreeMoveMessage(worktreeReadyText(project, row)),
    };
  } catch (error) {
    await Session.destroy({ where: { id: sessionId, userId } });
    const shown = shownText(error);
    if (shown !== null) throw new LibraryError(`The worktree was not made: ${shown}`, 'conflict');
    throw error;
  }
};
