import { coalesceSoon, repositoryPushed } from '../githubEvents';

const PUSH_DEBOUNCE_MS = 2_000;

export const refreshAfterPushSoon = (userId: number, projectId: number): void => {
  coalesceSoon(`push:${projectId}`, PUSH_DEBOUNCE_MS, async () =>
    Promise.resolve(repositoryPushed({ userId, projectId })),
  );
};
