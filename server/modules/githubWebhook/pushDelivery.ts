import { coalesceSoon } from '../githubEvents';
import { refreshProjectAfterPush } from '../worktrees';

const PUSH_DEBOUNCE_MS = 2_000;

// A push (or a pull request ended) changed the repository on GitHub: fetch it and judge the
// project's worktrees on it. The fetch refreshes the shared folder, whose default branch event
// fires the board file triggers (board/triggers.ts).
export const refreshAfterPushSoon = (userId: number, projectId: number): void => {
  coalesceSoon(`push:${projectId}`, PUSH_DEBOUNCE_MS, async () => {
    await refreshProjectAfterPush(userId, projectId);
  });
};
