/*
 * One project's git work, one piece at a time: everything that writes the project's hub-owned
 * repository (a fetch, a worktree added or removed, a commit, a merge, a push) runs through
 * withProjectLock, so two sessions of one project never race on the refs and lock files the
 * worktrees share. Process memory, like the turns: the hub is one process. A piece that fails does
 * not hold up the next.
 */

const queues = new Map<number, Promise<void>>();

export const withProjectLock = async <T>(projectId: number, work: () => Promise<T>): Promise<T> => {
  const result = (queues.get(projectId) ?? Promise.resolve()).then(work);
  const settled = (): void => undefined;
  const tail: Promise<void> = result.then(settled, settled).then(() => {
    if (queues.get(projectId) === tail) queues.delete(projectId);
  });
  queues.set(projectId, tail);
  return result;
};
