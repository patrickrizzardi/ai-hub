import type { SessionMode } from '../../../shared/validation/Session';
import Session from '../../database/models/Session';
import { LibraryError } from '../library/errors';
import { conversationText } from './handOffConversation';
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
 * a replacement the replaced session's conversation (handOffConversation.ts, read by
 * replacedConversation before the new session's row exists) and then the dispatcher's handoff
 * (replacementHandoff.ts), the order a hand-off's first message has.
 */
export interface ChildStart {
  worktree?: ChildWorktree | undefined;
  replaces?: Replaced | undefined;
  takes?: string | undefined;
  adopted?: Adopted | undefined;
}

// What makeChildPlace takes: the replacement with the conversation read by replacedConversation.
export interface ChildPlaceStart extends Omit<ChildStart, 'replaces'> {
  replaces?: (Replaced & { conversation: string }) | undefined;
}

// The conversation of the session a replacement dispatch takes over from, and of the chain it belongs
// to, word for word (handOffConversation.ts), for the new session's first message. Read before the
// new session's row exists, so a transcript that cannot be read leaves no session behind. The
// replaced session is checked by checkChildStart first. O(total transcript size) time and memory.
export const replacedConversation = async (
  userId: number,
  { sessionId }: Replaced,
): Promise<string> => {
  const replaced = await Session.findOne({
    where: { id: sessionId, userId },
    attributes: ['id', 'parentSessionId'],
  });
  if (replaced === null) throw new LibraryError('No such session', 'notFound');
  return conversationText(userId, replaced, { briefIsShown: false });
};

// The replacement with its conversation read (undefined for a start that replaces none), and the id
// the new session's row records as the one it replaces (sessions.replacesSessionId).
export const withReplacedConversation = async (
  userId: number,
  replaces: Replaced | undefined,
): Promise<{ replacement: ChildPlaceStart['replaces']; replacesSessionId: string | null }> =>
  replaces === undefined
    ? { replacement: undefined, replacesSessionId: null }
    : {
        replacement: { ...replaces, conversation: await replacedConversation(userId, replaces) },
        replacesSessionId: replaces.sessionId,
      };

// A hand-off's successor (handOff.ts): its row and worktree takeover are done, and `place` is the
// worktree it was given, null for the project's shared folder.
export interface Adopted {
  place: ChildPlace | null;
}

// Before the new session's row exists: refuses an ask that cannot be met, so a refusal leaves no
// session behind (makeChildWorktree and takeOverWorktree delete the row for what only the work can find out).
export const checkChildStart = async (
  { userId, projectId, mode }: { userId: number; projectId: number | null; mode: SessionMode },
  { worktree, replaces, takes }: ChildStart,
): Promise<void> => {
  if (worktree === undefined && replaces === undefined && takes === undefined) return;
  if (projectId === null || mode === 'consult') {
    throw new LibraryError(
      'A worktree is made or taken over only for a new session in a project, never one with no project or a consultant.',
      'conflict',
    );
  }
  if ([worktree, replaces, takes].filter((asked) => asked !== undefined).length > 1) {
    throw new LibraryError(
      'A new session gets one worktree: one of its own, the one of the session it replaces, or the one it takes over.',
      'conflict',
    );
  }
  if (takes !== undefined) {
    await checkHandoff({ userId, replacedSessionId: takes, projectId });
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
  { worktree, replaces, takes, adopted }: ChildPlaceStart,
): Promise<ChildPlace | null> => {
  if (adopted !== undefined) return adopted.place;
  if (takes !== undefined) {
    const { cwd, gitDir, note } = await takeOverWorktree(ids, takes);
    return { cwd, gitDir, note };
  }
  if (replaces !== undefined) {
    const taken = await takeOverWorktree(ids, replaces.sessionId);
    return {
      ...taken,
      note: [
        taken.note,
        replaces.conversation,
        handoffText(replaces.handoff, DISPATCHER_HANDOFF_HEADER),
      ].join('\n\n'),
    };
  }
  if (worktree !== undefined) return makeChildWorktree(ids, worktree);
  return null;
};
