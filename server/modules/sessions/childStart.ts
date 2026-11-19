import type { SessionMode } from '../../../shared/validation/Session';
import { LibraryError } from '../library/errors';
import { makeChildWorktree } from './childWorktree';
import type { ChildWorktree } from './childWorktree';
import { DISPATCHER_HANDOFF_HEADER, handoffText } from './replacementHandoff';
import type { Replaced } from './replacementHandoff';
import { checkHandoff, takeOverWorktree } from './worktreeHandoff';

/*
 * Where a new session in a project starts when its dispatcher asked for a worktree of it: one made
 * for it (childWorktree.ts) or the replaced session's, taken over (worktreeHandoff.ts). Neither
 * asked is the project's shared folder, and nothing here. The one path both go through, so what a
 * start adds to the session's first message is decided in one place: the worktree's note, and for
 * a replacement the dispatcher's handoff (replacementHandoff.ts) after it.
 */
export interface ChildStart {
  worktree?: ChildWorktree | undefined;
  replaces?: Replaced | undefined;
  adopted?: Adopted | undefined;
}

// A hand-off's successor (handOff.ts): its row and worktree takeover are done, and `place` is the
// worktree it was given, null for the project's shared folder.
export interface Adopted {
  place: ChildPlace | null;
}

// Before the new session's row exists: refuses an ask that cannot be met, so a refusal leaves no
// session behind (makeChildWorktree and takeOverWorktree delete the row for what only the work can find out).
export const checkChildStart = async (
  { userId, projectId, mode }: { userId: number; projectId: number | null; mode: SessionMode },
  { worktree, replaces }: ChildStart,
): Promise<void> => {
  if (worktree === undefined && replaces === undefined) return;
  if (projectId === null || mode === 'consult') {
    throw new LibraryError(
      'A worktree is made or taken over only for a new session in a project, never one with no project or a consultant.',
      'conflict',
    );
  }
  if (worktree !== undefined && replaces !== undefined) {
    throw new LibraryError(
      'A new session gets either a worktree of its own or the worktree of the session it replaces, not both.',
      'conflict',
    );
  }
  if (replaces !== undefined) {
    await checkHandoff({ userId, replacedSessionId: replaces.sessionId, projectId });
  }
};

export interface ChildPlace {
  cwd: string;
  gitDir: string;
  note: string;
}

// The folder, repository and first-message note of the worktree the new session starts in; null
// when it asked for none.
export const makeChildPlace = async (
  ids: { userId: number; sessionId: string; projectId: number },
  { worktree, replaces, adopted }: ChildStart,
): Promise<ChildPlace | null> => {
  if (adopted !== undefined) return adopted.place;
  if (replaces !== undefined) {
    const taken = await takeOverWorktree(ids, replaces.sessionId);
    return {
      ...taken,
      note: `${taken.note}\n\n${handoffText(replaces.handoff, DISPATCHER_HANDOFF_HEADER)}`,
    };
  }
  if (worktree !== undefined) return makeChildWorktree(ids, worktree);
  return null;
};
