import type { SessionView } from '@/features/sessions/api/types';
import type { WorktreeChangeStatus, WorktreeView } from '@shared/validation/Worktree';

import type { RunState } from '../../org/running/sessionTrees';
import { runState } from '../../org/running/sessionTrees';

/*
 * How the Editor section reads a project's worktrees: one row per live worktree, the owner's own
 * first, then the agents', each with whose it is and what its agent is doing, and the worktree of
 * the owner's that Commit… and Push act on.
 */

export const plural = (count: number, one: string): string =>
  `${count} ${one}${count === 1 ? '' : 's'}`;

export interface WorktreeRow {
  readonly worktree: WorktreeView;
  /** The owner's own worktree, made from the Editor, rather than an agent's. */
  readonly mine: boolean;
  /** Whose worktree it is: its agent's name, or null when it is the owner's or its session is gone or unknown. */
  readonly who: string | null;
  /**
   * A run of its session is open: the agent may write here at any moment, so unlocking it says its
   * agent is still working in it.
   */
  readonly running: boolean;
  /** Its agent has not finished: running, or waiting on an answer. */
  readonly live: boolean;
  /** What its agent is doing, in the session's own states; null for the owner's worktree and for a session that is gone. */
  readonly state: RunState | null;
}

/** What an agent with a worktree is doing, in the session's own states. */
const stateOf = (
  session: SessionView | undefined,
): Pick<WorktreeRow, 'running' | 'live' | 'state'> => {
  if (session === undefined) {
    return { running: false, live: false, state: null };
  }
  // blocked on a question to the owner: it needs you, whatever else the run is in
  if (session.askingOwner) {
    return { running: false, live: true, state: 'need' };
  }
  if (session.state === 'running' || session.state === 'waiting') {
    return { running: true, live: true, state: 'run' };
  }
  const state = runState(session, session.parentSessionId !== null);
  return { running: false, live: state === 'need' || state === 'wait', state };
};

const order = (row: WorktreeRow): number => {
  if (row.mine) {
    return 0;
  }
  if (row.running) {
    return 1;
  }
  return row.live ? 2 : 3;
};

const newestFirst = (a: WorktreeView, b: WorktreeView): number =>
  b.createdAt.localeCompare(a.createdAt) || b.id - a.id;

/** A worktree of the owner's own: no agent, nothing running in it. */
const ownRow = (worktree: WorktreeView): WorktreeRow => ({
  worktree,
  mine: true,
  who: null,
  running: false,
  live: false,
  state: null,
});

const agentRow = (
  worktree: WorktreeView,
  sessions: ReadonlyArray<SessionView>,
  agentName: (agentId: number) => string | null,
): WorktreeRow => {
  const session =
    worktree.sessionId === null
      ? undefined
      : sessions.find((candidate) => candidate.id === worktree.sessionId);
  const who = session === undefined || session.agentId === null ? null : agentName(session.agentId);
  return { worktree, mine: false, who, ...stateOf(session) };
};

export const worktreeSessionIds = (worktrees: ReadonlyArray<WorktreeView>): Array<string> =>
  worktrees.flatMap((worktree) => (worktree.sessionId === null ? [] : [worktree.sessionId]));

/** What the rows are read against: the agents' sessions and their names. */
export interface RowContext {
  readonly sessions: ReadonlyArray<SessionView>;
  readonly agentName: (agentId: number) => string | null;
}

/**
 * The project's live worktrees as rows: the owner's own first, then agents running, then those
 * waiting, then the rest, each group newest first.
 */
export const worktreeRows = (
  projectId: number,
  worktrees: ReadonlyArray<WorktreeView>,
  { sessions, agentName }: RowContext,
): Array<WorktreeRow> =>
  worktrees
    .filter((worktree) => worktree.projectId === projectId)
    .map((worktree) =>
      worktree.kind === 'owner' ? ownRow(worktree) : agentRow(worktree, sessions, agentName),
    )
    .sort((a, b) => order(a) - order(b) || newestFirst(a.worktree, b.worktree));

/**
 * The worktree of the owner's that Commit… and Push act on: the one picked last while it is still
 * live, else the first of the owner's (the newest); null when the owner has none.
 */
export const commitTargetRow = (
  rows: ReadonlyArray<WorktreeRow>,
  pickedId: number | undefined,
): WorktreeRow | null =>
  rows.find((row) => row.mine && row.worktree.id === pickedId) ??
  rows.find((row) => row.mine) ??
  null;

/** "your worktree (patrick-shop)", "builder’s worktree", or "this agent’s worktree" when its agent is not known. */
export const worktreeOf = (row: WorktreeRow): string => {
  if (row.mine) {
    return `your worktree (${row.worktree.branch})`;
  }
  return row.who === null ? 'this agent’s worktree' : `${row.who}’s worktree`;
};

/** How a changed file's status letter is coloured: new, gone, in conflict, or changed. */
export const statusTone = (
  status: WorktreeChangeStatus,
): 'new' | 'gone' | 'conflict' | 'changed' => {
  if (status === 'U' || status === 'A') {
    return 'new';
  }
  if (status === 'D') {
    return 'gone';
  }
  return status === 'C' ? 'conflict' : 'changed';
};
