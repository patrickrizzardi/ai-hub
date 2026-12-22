import type { ArtifactMarkView } from '../../../shared/validation/Artifact';
import { formatMarks } from './format';
import { assignSentSession, claimUnsentMarks, releaseMarks } from './marks';
import { takeInOutsideMarks } from './share/intake';

/*
 * The artifact half of the owner's chat message (shared/validation/Socket.ts `artifactId`): takes
 * every new, changed and deleted mark of the artifact since the last send for the session the
 * message goes to, and answers the message
 * text with the marks appended as the structured block (format.ts, grouped by frame label),
 * blank-line separated, plus `giveBack`, which the caller runs if the message is then refused so the marks go out with the next
 * one instead. With no unsent marks the text is unchanged and giveBack does nothing. A refusal
 * (an artifact that is not the user's, a database error) is thrown as an ArtifactError, for the
 * transport to answer: this is called from the socket handler, which has no result path.
 * The block is part of the message, so it shows in the owner's chat as sent.
 */
export const withArtifactMarks = async (
  userId: number,
  artifactId: string,
  sessionId: string | null,
  text: string,
): Promise<{
  text: string;
  giveBack: () => Promise<void>;
  assignTo: (sessionId: string) => Promise<void>;
}> => {
  await takeInOutsideMarks({ artifactId, userId });
  const claimed = await claimUnsentMarks(userId, artifactId, sessionId);
  if (!claimed.ok) {
    throw claimed.error.kind === 'failed' && claimed.error.cause !== undefined
      ? claimed.error.cause
      : claimed.error;
  }
  const { artifact, marks, previous, frameNames } = claimed.value;
  const block = formatMarks(artifact, marks, frameNames, { deltas: true });
  const given: Array<ArtifactMarkView> = marks;
  return {
    text: block === '' ? text : [text, block].filter((part) => part !== '').join('\n\n'),
    giveBack: async () => {
      const released = await releaseMarks(userId, sessionId, previous);
      if (!released.ok) console.error('Giving artifact marks back failed', released.error);
    },
    assignTo: async (assigned) => {
      const result = await assignSentSession(userId, assigned, given);
      if (!result.ok) throw result.error;
    },
  };
};
