import { AsyncLocalStorage } from 'node:async_hooks';

export const BACKGROUND_GIT_NICENESS = 19;

const backgroundScope = new AsyncLocalStorage<true>();
const lockScope = new AsyncLocalStorage<true>();

export const runGitInBackground = async <Result>(work: () => Promise<Result>): Promise<Result> =>
  backgroundScope.run(true, work);

export const runGitUnderLock = async <Result>(work: () => Promise<Result>): Promise<Result> =>
  lockScope.run(true, work);

export const lowerBackgroundGit = (prefix: Array<string> | undefined): Array<string> | undefined =>
  backgroundScope.getStore() === true && lockScope.getStore() !== true
    ? ['nice', '-n', String(BACKGROUND_GIT_NICENESS), ...(prefix ?? [])]
    : prefix;
