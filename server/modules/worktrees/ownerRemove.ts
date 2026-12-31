import * as v from 'valibot';
import Worktree from '../../database/models/Worktree';
import { liveWorktreeStatuses, WorktreeRemoveSchema } from '../../../shared/validation/Worktree';
import type { WorktreeView } from '../../../shared/validation/Worktree';
import { LibraryError } from '../library/errors';
import { WorktreeError } from './errors';
import { assessLoss, LossRefused, removeWorktree } from './lifecycle';
import type { Loss } from './lifecycle';
import { viewWithDefault } from './store';
import { findOwned } from '../findOwned';

/*
 * The owner's removal of one worktree (DELETE /api/v1/worktrees/:id): the way out of a worktree no
 * tool can remove, such as one whose folder is gone while its branch holds commits GitHub lacks. A
 * worktree holding work not on GitHub is refused with an UnsavedWork naming that work and a
 * lossToken (its fingerprint, lifecycle.ts Loss); the owner's acknowledgement must send that token
 * back, and removeWorktree, under the project's lock and after a fetch, removes it only while the
 * work is still exactly that, judged again once the worktree's editor has stopped. Work that
 * changed meanwhile is refused the same way, with a new token; the editor stays stopped. A
 * worktree whose session has a run going is refused. Nothing wakes the session: its next run starts
 * in the project's shared folder, read-only.
 */

const LIVE: ReadonlyArray<string> = liveWorktreeStatuses;

export class UnsavedWork extends LibraryError {
  readonly lossToken: string;
  // what it holds, in words (lifecycle.ts lossText)
  readonly lost: string;

  constructor(message: string, lossToken: string, lost: string) {
    super(message, 'conflict');
    this.lossToken = lossToken;
    this.lost = lost;
  }
}

export const removeByOwner = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<WorktreeView> => {
  const { acknowledgeLostWork, lossToken } = v.parse(
    WorktreeRemoveSchema,
    typeof body === 'object' && body !== null ? body : {},
  );
  const row = await findOwned(
    Worktree,
    { id, userId },
    () => new LibraryError('No such worktree', 'notFound'),
  );
  if (!LIVE.includes(row.status)) {
    throw new LibraryError(`Worktree ${id} was ${row.status} already.`, 'conflict');
  }
  const loss = await assessLoss(row);
  const unsaved = (held: Loss & { lost: string }): UnsavedWork =>
    new UnsavedWork(
      `Worktree ${id} on ${row.branch} holds ${held.lost}. Send acknowledgeLostWork: true with this lossToken to remove it anyway.`,
      held.fingerprint,
      held.lost,
    );
  if (loss.lost !== null && (!acknowledgeLostWork || lossToken !== loss.fingerprint)) {
    throw unsaved({ ...loss, lost: loss.lost });
  }
  try {
    const removed = await removeWorktree(row, 'removed', {
      approved: loss.lost === null ? null : loss.fingerprint,
      notWhileRunning: true,
    });
    return await viewWithDefault(removed);
  } catch (error) {
    // work that appeared since the owner looked (an editor's last save while it stopped) is asked
    // about again, with its own token
    if (error instanceof LossRefused && error.loss.lost !== null) {
      throw unsaved({ ...error.loss, lost: error.loss.lost });
    }
    if (error instanceof WorktreeError) throw new LibraryError(error.message, 'conflict');
    throw error;
  }
};
