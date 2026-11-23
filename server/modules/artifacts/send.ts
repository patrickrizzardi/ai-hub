import type { ArtifactMarkView } from '../../../shared/validation/Artifact';
import { formatMarks } from './format';
import { claimUnsentMarks, claimUnsentMarksOfBoard, releaseMarks } from './marks';

/*
 * The artifact half of the owner's chat message (shared/validation/Socket.ts `artifactId`): takes
 * every unsent mark of the artifact for the session the message goes to, and answers the message
 * text with the marks appended as the structured block (format.ts), blank-line separated, plus
 * `giveBack`, which the caller runs if the message is then refused so the marks go out with the next
 * one instead. With no unsent marks the text is unchanged and giveBack does nothing. A refusal
 * (an artifact that is not the user's, a database error) is thrown as an ArtifactError, for the
 * transport to answer: this is called from the socket handler, which has no result path.
 * The block is part of the message, so it shows in the owner's chat as sent.
 */
export const withArtifactMarks = async (
  userId: number,
  artifactId: string,
  sessionId: string,
  text: string,
): Promise<{ text: string; giveBack: () => Promise<void> }> => {
  const claimed = await claimUnsentMarks(userId, artifactId, sessionId);
  if (!claimed.ok) {
    throw claimed.error.kind === 'failed' && claimed.error.cause !== undefined
      ? claimed.error.cause
      : claimed.error;
  }
  const { artifact, marks } = claimed.value;
  const block = formatMarks(artifact, marks);
  const given: Array<ArtifactMarkView> = marks;
  return {
    text: block === '' ? text : [text, block].filter((part) => part !== '').join('\n\n'),
    giveBack: async () => {
      const released = await releaseMarks(userId, sessionId, given);
      if (!released.ok) console.error('Giving artifact marks back failed', released.error);
    },
  };
};

/*
 * The board half of the owner's chat message (shared/validation/Socket.ts `boardId`): the same as
 * withArtifactMarks for every frame's artifact of the board, taken in one transaction and appended
 * grouped by frame, one block per artifact (format.ts: its title, id, link and latest version),
 * blank-line separated, in frame order. giveBack returns all of them if the message is refused. A
 * board that is not the user's is thrown as an ArtifactError, as above.
 */
export const withBoardMarks = async (
  userId: number,
  boardId: string,
  sessionId: string,
  text: string,
): Promise<{ text: string; giveBack: () => Promise<void> }> => {
  const claimed = await claimUnsentMarksOfBoard(userId, boardId, sessionId);
  if (!claimed.ok) {
    throw claimed.error.kind === 'failed' && claimed.error.cause !== undefined
      ? claimed.error.cause
      : claimed.error;
  }
  const blocks = claimed.value.map(({ artifact, marks }) => formatMarks(artifact, marks));
  const given: Array<ArtifactMarkView> = claimed.value.flatMap(({ marks }) => marks);
  return {
    text: [text, ...blocks].filter((part) => part !== '').join('\n\n'),
    giveBack: async () => {
      const released = await releaseMarks(userId, sessionId, given);
      if (!released.ok) console.error('Giving board marks back failed', released.error);
    },
  };
};
