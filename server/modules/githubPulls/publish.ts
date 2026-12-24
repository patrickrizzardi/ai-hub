import { hasListener, publishRowUpdated } from '../library';
import { storedPullOf, storedPullsByNumber } from './store';

export const publishPullNumbers = async (
  userId: number,
  projectId: number,
  numbers: ReadonlyArray<number>,
): Promise<void> => {
  if (numbers.length === 0 || !hasListener(userId)) return;
  for (const pull of await storedPullsByNumber(userId, projectId, numbers)) {
    publishRowUpdated(userId, {
      type: 'rowUpdated',
      kind: 'pull',
      row: { projectId, pull: storedPullOf(pull) },
    });
  }
};
