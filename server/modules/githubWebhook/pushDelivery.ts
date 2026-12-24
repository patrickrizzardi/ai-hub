import { fireFileTriggersOfProject } from '../board/triggers';
import { coalesceSoon } from '../githubEvents';
import { refreshProjectAfterPush } from '../worktrees';

const PUSH_DEBOUNCE_MS = 2_000;

// A push (or a pull request ended) changed the repository on GitHub: fetch it, judge the project's
// worktrees on it, and fire the board file triggers its new commits match.
export const refreshAfterPushSoon = (userId: number, projectId: number): void => {
  coalesceSoon(`push:${projectId}`, PUSH_DEBOUNCE_MS, async () => {
    await refreshProjectAfterPush(userId, projectId);
    await fireFileTriggersOfProject(projectId);
  });
};
