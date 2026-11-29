/*
 * The ops behind the tools that only read git for an agent (git_log; git.ts), part of GitOps
 * (contract.ts). Kept apart from the rest of GitOps so a new read tool does not grow contract.ts.
 */
export interface GitReadOps {
  log: (input: { limit?: number | undefined; bodies?: boolean | undefined }) => Promise<string>;
  show: (input: { ref: string; paths?: Array<string> | undefined }) => Promise<string>;
  read: (input: { ref: string; path: string; fromLine?: number | undefined }) => Promise<string>;
}

export const gitReadOpNames = ['log', 'show', 'read'] as const satisfies ReadonlyArray<
  keyof GitReadOps
>;
