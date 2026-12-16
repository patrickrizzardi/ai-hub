export type Fence = (text: string) => string;

export interface RunReportDeps {
  tokenOf: (userId: number) => Promise<string>;
  failingJobLog: (token: string, slug: string, jobId: number, fence: Fence) => Promise<string>;
  shortSha: (sha: string) => string;
  textFor: (userId: number, build: (fence: Fence) => string | Promise<string>) => Promise<string>;
}

export interface RunWatchDeps extends RunReportDeps {
  deliver: (userId: number, sessionId: string, report: string) => Promise<void>;
}

export interface RunWatchContext {
  userId: number;
  sessionId: string;
  guarded: (
    tool: 'mcp__hub__watch_run' | 'mcp__hub__wait_for_run',
    work: (fence: Fence) => Promise<string>,
  ) => Promise<string>;
  projectOf: () => Promise<{ id: number; slug: string }>;
  refuse: (message: string) => Error;
  checkedBranch: (branch: string) => string;
  checkedWorkflow: (workflow: string) => string;
  holdSignal: () => { signal: AbortSignal; stop: () => void };
  markWaiting: () => () => void;
}

export interface RunWatchOps {
  watchRun: (input: RunNaming) => Promise<string>;
  waitForRun: (signal: AbortSignal | undefined, input: RunNaming) => Promise<string>;
}

export interface RunNaming {
  runId?: number | undefined;
  workflow?: string | undefined;
  branch?: string | undefined;
}
