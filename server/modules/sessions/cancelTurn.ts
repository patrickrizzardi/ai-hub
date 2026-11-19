import { runningTurn } from './turns';
import { ownedSession } from './sessions';

// Stops the session's running turn, if it has one; the session must be the user's.
export const cancelTurn = async (userId: number, sessionId: string): Promise<void> => {
  const session = await ownedSession(userId, sessionId);
  runningTurn(session.id)?.cancel();
};
