import { hasListener, publishRow } from '../library';
import { storedPullOf, storedPullsByNumber } from './store';

export const publishPullNumbers = async (
  userId: number,
  projectId: number,
  numbers: ReadonlyArray<number>,
): Promise<void> => {
  if (numbers.length === 0 || !hasListener(userId)) return;
  for (const pull of await storedPullsByNumber(userId, projectId, numbers)) {
    publishRow(userId, 'pull', { projectId, pull: storedPullOf(pull) });
  }
};
