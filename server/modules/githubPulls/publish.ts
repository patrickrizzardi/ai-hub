import { publishRowUpdated } from '../library/rowUpdated';
import { storedPullOf } from './store';
import type { StoredPullDetail } from './store';

export const publishPull = (userId: number, projectId: number, pull: StoredPullDetail): void => {
  publishRowUpdated(userId, {
    type: 'rowUpdated',
    kind: 'pull',
    row: { projectId, pull: storedPullOf(pull) },
  });
};
