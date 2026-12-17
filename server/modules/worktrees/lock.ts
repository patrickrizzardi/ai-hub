import { runGitUnderLock } from '../git';

/*
 * One project's git work, one piece at a time: everything that writes the project's hub-owned
 * repository (a fetch, a worktree added or removed, a commit, a merge, a push) runs through
 * withProjectLock, so two sessions of one project never race on the refs and lock files the
 * worktrees share. Process memory, like the turns: the hub is one process. A piece that fails does
 * not hold up the next.
 */

const queues = new Map<string, Promise<void>>();

const serialized = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
  const result = (queues.get(key) ?? Promise.resolve()).then(async () => runGitUnderLock(work));
  const settled = (): void => undefined;
  const tail: Promise<void> = result.then(settled, settled).then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  queues.set(key, tail);
  return result;
};

export const withProjectLock = async <T>(projectId: number, work: () => Promise<T>): Promise<T> =>
  serialized(`project:${projectId}`, work);

// One pull request's merge at a time, whoever asks (the verdict sweep, pr_merge, an approval): the
// second finds it merged. Taken outside the project's lock, never inside it.
export const withPullLock = async <T>(
  projectId: number,
  pullKey: string | number,
  work: () => Promise<T>,
): Promise<T> => serialized(`pull:${projectId}:${pullKey}`, work);
