import { AsyncLocalStorage } from 'node:async_hooks';

export type BackgroundCaller =
  | 'verdictSweep'
  | 'releaseSweep'
  | 'ciWake'
  | 'proofComment'
  | 'worktreeReconcile'
  | 'proofCleanup'
  | 'requiredChecks'
  | 'mergeEvent'
  | 'webhookRegistration'
  | 'githubPullSync';

export type GithubCaller = BackgroundCaller | 'interactive';

export interface CallContext {
  caller: GithubCaller;
  background: boolean;
}

const INTERACTIVE: CallContext = { caller: 'interactive', background: false };

const storage = new AsyncLocalStorage<CallContext>();

export const asBackground = async <Result>(
  caller: BackgroundCaller,
  work: () => Promise<Result>,
): Promise<Result> => storage.run({ caller, background: true }, work);

export const currentCall = (): CallContext => storage.getStore() ?? INTERACTIVE;
