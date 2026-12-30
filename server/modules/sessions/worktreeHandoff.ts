import type { Transaction } from 'sequelize';
import Session from '../../database/models/Session';
import type Worktree from '../../database/models/Worktree';
import { LibraryError } from '../library/errors';
import { shownText } from '../worktrees/errors';
import { exists, worktreeTakenOverText } from '../worktrees/lifecycle';
import { withProjectLock } from '../worktrees/lock';
import { repoPath } from '../worktrees/paths';
import { repoProjectOf } from '../worktrees/project';
import {
  holdForHandoff,
  isBeingRemoved,
  liveWorktreeOf,
  publishWorktree,
} from '../worktrees/store';
import { worktreeMoveMessage } from './hubMessage';
import { heldCount, isBusy } from './turns';
import { findOwned } from '../findOwned';

/*
 * A replacement dispatch (dispatch_agent with replacesSessionId): the new session takes over the
 * worktree of the session it replaces. The existing worktree row, folder and branch are
 * reassigned, never checked out again into a new folder: the folder's untracked and ignored files
 * (a Rust target/, node_modules/) are what a fresh session would otherwise rebuild from nothing.
 *
 * checkHandoff runs before the new session's row exists, so a refusal leaves nothing behind. The
 * replaced session must be the user's, in the project of the new one, idle (no run going or held
 * to start) and hold a live worktree there that is not being removed and whose folder is there.
 * takeOverWorktree then, under the project's lock like every other change of a worktree, checks
 * that again and moves the row's sessionId to the new session, whose first message says so. The
 * replaced session loses the worktree by that one write: its next turn runs in the project's
 * shared, read-only folder (store.ts placeOf), as after a removal; it is not sent a message, since
 * it is idle and a message would start a run. Like makeChildWorktree, a refusal here deletes the
 * new session's row again.
 */

const refused = (reason: string): LibraryError =>
  new LibraryError(`The worktree was not handed over: ${reason}`, 'conflict');

// The replaced session's worktree when it may be handed over, else the refusal with its reason.
const handoffRow = async (
  userId: number,
  replacedSessionId: string,
  projectId: number,
  allowBusy: boolean,
): Promise<{ row: Worktree; release: () => void }> => {
  const replaced = await findOwned(
    Session,
    { id: replacedSessionId, userId },
    () => new LibraryError('No such session', 'notFound'),
  );
  if (replaced.projectId !== projectId) {
    throw refused(`session ${replacedSessionId} is not in the project the new agent works in.`);
  }
  const row = await liveWorktreeOf(userId, replacedSessionId);
  if (row === null) throw refused(`session ${replacedSessionId} has no worktree.`);
  if (
    row.projectId !== projectId ||
    row.removalReason !== null ||
    isBeingRemoved(row.id) ||
    !(await exists(row.path))
  ) {
    throw refused(
      `the worktree of session ${replacedSessionId} is being removed, its folder is gone, or it belongs to another project.`,
    );
  }
  // After the last await, and nothing awaits between this look and the hold: a message to the
  // session takes its own hold before its first await (sessionOrder.ts), so a run being prepared
  // in the worktree is seen here, and a run that begins later reads the hold (store.ts placeOf)
  // and works in the project's shared folder instead of a folder that is no longer its own.
  if (!allowBusy && (isBusy(replacedSessionId) || heldCount(replacedSessionId) > 0)) {
    throw refused(
      `session ${replacedSessionId} has a run going; wait for it to finish (wait_for_agents) or stop it first.`,
    );
  }
  return { row, release: holdForHandoff(row.id, replacedSessionId) };
};

export const checkHandoff = async ({
  userId,
  replacedSessionId,
  projectId,
}: {
  userId: number;
  replacedSessionId: string;
  projectId: number;
}): Promise<void> => {
  (await handoffRow(userId, replacedSessionId, projectId, false)).release();
};

/*
 * handOff.ts passes `transaction` and `allowBusy`: the worktree row is reassigned inside the
 * hand-off's transaction (the row stays locked until it commits, and a failure leaves it where it
 * was, and the new session's row is the caller's to roll back, never destroyed here), the session
 * replaced may be mid-run (the run that calls hand_off is its own), and the worktree's push to the
 * owner's clients is returned as `publish` for the caller to call once the transaction committed.
 */
export const takeOverWorktree = async (
  { userId, sessionId, projectId }: { userId: number; sessionId: string; projectId: number },
  replacedSessionId: string,
  { transaction, allowBusy = false }: { transaction?: Transaction; allowBusy?: boolean } = {},
): Promise<{ cwd: string; gitDir: string; note: string; publish: () => void }> => {
  try {
    const project = await repoProjectOf(userId, projectId);
    return await withProjectLock(projectId, async () => {
      const { row, release } = await handoffRow(userId, replacedSessionId, projectId, allowBusy);
      try {
        await row.update({ sessionId }, { transaction: transaction ?? null });
      } finally {
        release();
      }
      const publish = (): void => {
        publishWorktree(row);
      };
      if (transaction === undefined) publish();
      return {
        cwd: row.path,
        gitDir: repoPath(row.projectId),
        note: worktreeMoveMessage(worktreeTakenOverText(project, row, replacedSessionId)),
        publish,
      };
    });
  } catch (error) {
    if (transaction === undefined) await Session.destroy({ where: { id: sessionId, userId } });
    const shown = error instanceof LibraryError ? null : shownText(error);
    if (shown !== null) throw refused(shown);
    throw error;
  }
};

export const takenWorktreeNote = async (
  userId: number,
  { id, projectId }: { id: string; projectId: number | null },
  replacedSessionId: string,
): Promise<string | null> => {
  if (projectId === null) return null;
  const row = await liveWorktreeOf(userId, id);
  if (row === null) return null;
  const project = await repoProjectOf(userId, projectId);
  return worktreeMoveMessage(worktreeTakenOverText(project, row, replacedSessionId));
};
