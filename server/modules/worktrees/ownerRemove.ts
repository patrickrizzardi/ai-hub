import * as v from 'valibot';
import Worktree from '../../database/models/Worktree';
import { liveWorktreeStatuses, WorktreeRemoveSchema } from '../../../shared/validation/Worktree';
import type { WorktreeView } from '../../../shared/validation/Worktree';
import { LibraryError } from '../library/errors';
import { WorktreeError } from './errors';
import { assessLoss, removeWorktree } from './lifecycle';
import { viewOf } from './store';

/*
 * The owner's removal of one worktree (DELETE /api/v1/worktrees/:id): the way out of a worktree no
 * tool can remove, such as one whose folder is gone while its branch holds commits GitHub lacks. A
 * worktree holding work not on GitHub is refused with an UnsavedWork naming that work and a
 * lossToken (its fingerprint, lifecycle.ts Loss); the owner's acknowledgement must send that token
 * back, and removeWorktree, under the project's lock and after a fetch, removes it only while the
 * work is still exactly that. A worktree whose session has a run going is refused. Nothing wakes
 * the session: its next run starts in the project's shared folder, read-only.
 */

const LIVE: ReadonlyArray<string> = liveWorktreeStatuses;

export class UnsavedWork extends LibraryError {
  readonly lossToken: string;

  constructor(message: string, lossToken: string) {
    super(message, 'conflict');
    this.lossToken = lossToken;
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
  const row = await Worktree.findOne({ where: { id, userId } });
  if (row === null) throw new LibraryError('No such worktree', 'notFound');
  if (!LIVE.includes(row.status)) {
    throw new LibraryError(`Worktree ${id} was ${row.status} already.`, 'conflict');
  }
  const loss = await assessLoss(row);
  if (loss.lost !== null && (!acknowledgeLostWork || lossToken !== loss.fingerprint)) {
    throw new UnsavedWork(
      `Worktree ${id} on ${row.branch} holds ${loss.lost}. Send acknowledgeLostWork: true with this lossToken to remove it anyway.`,
      loss.fingerprint,
    );
  }
  try {
    const removed = await removeWorktree(row, 'removed', {
      approved: loss.lost === null ? null : loss.fingerprint,
      notWhileRunning: true,
    });
    return viewOf(removed);
  } catch (error) {
    if (error instanceof WorktreeError) throw new LibraryError(error.message, 'conflict');
    throw error;
  }
};
