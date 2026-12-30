import type { DiffMode } from '../../git/repoGit';
import { gitReadOpNames } from './gitReadOps';
import type { GitReadOps } from './gitReadOps';

export type { DiffMode };

/*
 * The git and GitHub tools' operations (sessions/hubGit.ts), bound to the calling session: its own
 * worktree, its own project's GitHub repository, its own branch's pull request. Each answers with the
 * text the agent reads, already capped and scrubbed of the user's secret values; a refusal is a
 * HubToolError. The gated ones (push, prCreate, prMerge, issueCreate, merge, workflowDispatch, and worktreeRemove of a
 * worktree holding unsaved work) answer at once: done, when the project lets them run without the
 * owner, or submitted for the owner's approval, the decision following as a hub message.
 */
export type PullState = 'open' | 'closed';
export type IssueState = 'open' | 'closed' | 'all';
// ci_runs: how many runs it lists when none is asked for
export const RUNS_SHOWN_DEFAULT = 5;

// A workflow named by file (deploy.yml) or by id, safe to put in a request path.
export const WORKFLOW_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export type PullListState = 'open' | 'closed' | 'all';

export interface GitOps extends GitReadOps {
  worktreeCreate: (input: {
    branch?: string | undefined;
    base?: string | undefined;
    pull?: number | undefined;
  }) => Promise<string>;
  worktreeStatus: () => Promise<string>;
  worktreeRemove: (input: { reason?: string | undefined }) => Promise<string>;
  status: () => Promise<string>;
  diff: (input: { mode: DiffMode; paths?: Array<string> | undefined }) => Promise<string>;
  commit: (input: {
    message: string;
    paths?: Array<string> | undefined;
    trailers?: Array<string> | undefined;
    leaveUntrackedOut?: boolean | undefined;
  }) => Promise<string>;
  push: (input: { reason?: string | undefined }) => Promise<string>;
  sync: (input: { abort?: boolean | undefined; base?: string | undefined }) => Promise<string>;
  merge: (input: { reason?: string | undefined }) => Promise<string>;
  attachGithub: (input: { url: string; reason?: string | undefined }) => Promise<string>;
  prCreate: (input: {
    title: string;
    body: string;
    base?: string | undefined;
    draft?: boolean | undefined;
    branch?: string | undefined;
    reason?: string | undefined;
  }) => Promise<string>;
  prRead: (input: { number?: number | undefined; base?: string | undefined }) => Promise<string>;
  prComment: (input: {
    body: string;
    number?: number | undefined;
    base?: string | undefined;
  }) => Promise<string>;
  prUpdate: (input: {
    title?: string | undefined;
    body?: string | undefined;
    state?: PullState | undefined;
    readyForReview?: true | undefined;
    branch?: string | undefined;
    base?: string | undefined;
  }) => Promise<string>;
  prMerge: (input: {
    method?: 'merge' | 'squash' | 'rebase' | undefined;
    deleteBranch?: boolean | undefined;
    base?: string | undefined;
    reason?: string | undefined;
  }) => Promise<string>;
  issueRead: (input: { number: number }) => Promise<string>;
  issueList: (input: {
    state?: IssueState | undefined;
    labels?: Array<string> | undefined;
    limit?: number | undefined;
  }) => Promise<string>;
  issueComment: (input: { number: number; body: string }) => Promise<string>;
  issueCreate: (input: {
    title: string;
    body: string;
    labels?: Array<string> | undefined;
    reason?: string | undefined;
  }) => Promise<string>;
  checks: (input: { branch?: string | undefined; base?: string | undefined }) => Promise<string>;
  prProof: (input: { branch?: string | undefined; base?: string | undefined }) => Promise<string>;
  ciLogs: (input: { jobId: number }) => Promise<string>;
  waitForChecks: (
    signal: AbortSignal | undefined,
    input: { branch?: string | undefined; base?: string | undefined },
  ) => Promise<string>;
  ciRerunFailed: (input: {
    branch?: string | undefined;
    base?: string | undefined;
  }) => Promise<string>;
  prList: (input: {
    state?: PullListState | undefined;
    base?: string | undefined;
    author?: string | undefined;
  }) => Promise<string>;
  prDiff: (input: { number: number; paths?: Array<string> | undefined }) => Promise<string>;
  ciRuns: (input: {
    branch: string;
    workflow?: string | undefined;
    limit?: number | undefined;
  }) => Promise<string>;
  watchRun: (input: {
    runId?: number | undefined;
    workflow?: string | undefined;
    branch?: string | undefined;
  }) => Promise<string>;
  waitForRun: (
    signal: AbortSignal | undefined,
    input: {
      runId?: number | undefined;
      workflow?: string | undefined;
      branch?: string | undefined;
    },
  ) => Promise<string>;
  workflowDispatch: (input: {
    workflow: string;
    branch: string;
    inputs?: Record<string, string> | undefined;
    reason?: string | undefined;
  }) => Promise<string>;
}

export const gitOpNames = [
  'worktreeCreate',
  'worktreeStatus',
  'worktreeRemove',
  'status',
  'diff',
  ...gitReadOpNames,
  'commit',
  'push',
  'sync',
  'merge',
  'attachGithub',
  'prCreate',
  'prRead',
  'prComment',
  'prUpdate',
  'prMerge',
  'issueRead',
  'issueList',
  'issueComment',
  'issueCreate',
  'checks',
  'prProof',
  'ciLogs',
  'waitForChecks',
  'ciRerunFailed',
  'prList',
  'prDiff',
  'ciRuns',
  'watchRun',
  'waitForRun',
  'workflowDispatch',
] as const satisfies ReadonlyArray<keyof GitOps>;
