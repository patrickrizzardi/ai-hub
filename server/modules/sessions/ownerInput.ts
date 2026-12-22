import { TurnError } from '../claude';
import { LibraryError } from '../library';
import { dispatch } from './dispatch';
import { hubAttachOf } from './hubAttach';

interface Handover {
  userId: number;
  sessionId: string;
  text: string;
  onMessage: (messageId: string) => void;
}

export const shownMessage = (error: unknown): string | null =>
  error instanceof LibraryError || error instanceof TurnError ? error.message : null;

export const handedOver = async ({
  userId,
  sessionId,
  text,
  onMessage,
}: Handover): Promise<string | null> => {
  const handed: { messageId: string | null } = { messageId: null };
  try {
    await dispatch({
      userId,
      sessionId,
      text,
      skipRelevance: true,
      revive: true,
      attach: hubAttachOf,
      onSent: ({ id }) => {
        handed.messageId = id;
        onMessage(id);
      },
    });
  } catch (error) {
    if (handed.messageId === null) throw error;
    console.error(
      'An owner action was handed to the agent, then the hand-over reported an error',
      error,
    );
  }
  return handed.messageId;
};
