import { failQueuedAfterStop } from './reactions/settle';
import { runningTurn } from './turns';
import { ownedSession } from './sessions';

export const cancelTurn = async (userId: number, sessionId: string): Promise<void> => {
  const session = await ownedSession(userId, sessionId);
  const turn = runningTurn(session.id);
  if (turn === undefined) return;
  turn.cancel();
  turn.done
    .then(async ({ cancelled, undelivered, unopened }) => {
      if (!cancelled) return;
      const unopenedIds = unopened === undefined ? [] : [unopened.id, ...unopened.carried];
      await failQueuedAfterStop(session.id, [...undelivered.map(({ id }) => id), ...unopenedIds]);
    })
    .catch((error: unknown) => {
      if (error instanceof Error) console.error('Marking reactions stopped failed', error);
    });
};
