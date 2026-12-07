import type { SessionView } from '@/features/sessions/api/types';
import { formatAgo } from '@/lib/duration';
import type { WorktreeChangeStatus, WorktreeView } from '@shared/validation/Worktree';

import type { RunState } from '../../org/running/sessionTrees';
import { runState } from '../../org/running/sessionTrees';

/*
 * How the Editor section reads a project's worktrees: one picker row per live worktree, the owner's
 * own first ("yours · <branch>"), then the agents', each with whose it is and what its agent is
 * doing, and the lines the hub bar shows about them.
 */

export const plural = (count: number, one: string): string =>
  `${count} ${one}${count === 1 ? '' : 's'}`;

/** A row's mark in the picker: the green pulse of an agent working, the amber of one waiting. */
export type RowDot = 'run' | 'wait' | null;

export interface WorktreeRow {
  readonly worktree: WorktreeView;
  /** The owner's own worktree, made from the Editor, rather than an agent's. */
  readonly mine: boolean;
  /** Whose worktree it is: its agent's name, or null when it is the owner's or its session is gone or unknown. */
  readonly who: string | null;
  /** "builder · fix-login", or "yours · patrick-shop", as the picker and its button show it. */
  readonly name: string;
  /** "agent · working now", or "your worktree · branched from main 2h ago": whose, and what it is doing. */
  readonly sub: string;
  readonly dot: RowDot;
  /**
   * A run of its session is open: the agent may write here at any moment, so the editor shows the
   * amber band that the owner's edits land on its branch while it runs.
   */
  readonly running: boolean;
  /** Its agent has not finished: running, or waiting on an answer. */
  readonly live: boolean;
  /** What its agent is doing, in the session's own states; null for the owner's worktree and for a session that is gone. */
  readonly state: RunState | null;
}

/** What an agent with a worktree is doing, in the picker's words. */
const stateOf = (
  session: SessionView | undefined,
): Pick<WorktreeRow, 'dot' | 'running' | 'live' | 'state'> & { readonly doing: string } => {
  if (session === undefined) {
    return { doing: 'its session is gone', dot: null, running: false, live: false, state: null };
  }
  if (session.state === 'running') {
    return { doing: 'working now', dot: 'run', running: true, live: true, state: 'run' };
  }
  if (session.state === 'waiting') {
    return {
      doing: 'waiting on agents it dispatched',
      dot: 'run',
      running: true,
      live: true,
      state: 'run',
    };
  }
  const state = runState(session, session.parentSessionId !== null);
  const words: Record<typeof state, string> = {
    run: 'working now',
    need: 'waiting for you',
    wait: 'waiting on its dispatcher',
    idle: 'idle',
    done: 'done',
    fail: 'failed',
    stall: 'stalled',
    stop: 'stopped',
  };
  const waiting = state === 'need' || state === 'wait';
  return {
    doing: words[state],
    dot: waiting ? 'wait' : null,
    running: false,
    live: waiting,
    state,
  };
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
const ownRow = (worktree: WorktreeView, now: number): WorktreeRow => ({
  worktree,
  mine: true,
  who: null,
  name: `yours · ${worktree.branch}`,
  sub: `your worktree · branched from ${worktree.baseBranch} ${formatAgo(now - Date.parse(worktree.createdAt))}`,
  dot: null,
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
  const { doing, ...state } = stateOf(session);
  return {
    worktree,
    mine: false,
    who,
    name: `${who ?? 'agent'} · ${worktree.branch}`,
    sub: `agent · ${doing}`,
    ...state,
  };
};

/** What the rows are read against: the agents' sessions, their names, and the time now. */
export interface RowContext {
  readonly sessions: ReadonlyArray<SessionView>;
  readonly agentName: (agentId: number) => string | null;
  /** Dates the owner's worktrees ("2h ago"). */
  readonly now: number;
}

/**
 * The project's live worktrees as picker rows: the owner's own first, then agents running, then
 * those waiting, then the rest, each group newest first.
 */
export const worktreeRows = (
  projectId: number,
  worktrees: ReadonlyArray<WorktreeView>,
  { sessions, agentName, now }: RowContext,
): Array<WorktreeRow> =>
  worktrees
    .filter((worktree) => worktree.projectId === projectId)
    .map((worktree) =>
      worktree.kind === 'owner' ? ownRow(worktree, now) : agentRow(worktree, sessions, agentName),
    )
    .sort((a, b) => order(a) - order(b) || newestFirst(a.worktree, b.worktree));

/**
 * The row the section opens on: the one picked on this visit while it is still live, else the
 * first, which is the owner's own when there is one.
 */
export const pickedRow = (
  rows: ReadonlyArray<WorktreeRow>,
  pickedId: number | undefined,
): WorktreeRow | null => rows.find((row) => row.worktree.id === pickedId) ?? rows[0] ?? null;

/** The hub bar's line about the agents: how many work in their worktrees, or this one's end. */
export const agentsLine = (rows: ReadonlyArray<WorktreeRow>, open: WorktreeRow): string => {
  if (!open.live && !open.mine) {
    return open.who === null
      ? 'Its session is gone. Nothing is running in this worktree.'
      : `${open.who} finished here. Nothing is running in this worktree.`;
  }
  // an agent waiting on an answer is still at work in its worktree, as the picker's dot says
  const working = rows.filter((row) => row.live).length;
  if (working === 0) {
    return 'No agent is working in a worktree right now';
  }
  return working === 1
    ? '1 agent working in its own worktree'
    : `${working} agents working in their own worktrees`;
};

/** The hub bar's count of what the open worktree holds uncommitted. */
export const uncommittedLine = (count: number): string =>
  count === 0 ? 'No uncommitted changes' : `${plural(count, 'file')} changed · not committed`;

/** "your worktree (patrick-shop)", "builder’s worktree", or "this agent’s worktree" when its agent is not known. */
export const worktreeOf = (row: WorktreeRow): string => {
  if (row.mine) {
    return `your worktree (${row.worktree.branch})`;
  }
  return row.who === null ? 'this agent’s worktree' : `${row.who}’s worktree`;
};

/**
 * The branch a new worktree of the owner's starts from, when it is not the default branch: the base
 * of the first row (the owner's own when there is one). Null when the project has no worktree, or
 * that base is the project's default branch itself, which "from the default branch" already says, so
 * the picker shows one row for both.
 */
export const baseOf = (rows: ReadonlyArray<WorktreeRow>): string | null => {
  const first = rows[0]?.worktree;
  return first === undefined || first.baseBranch === first.defaultBranch ? null : first.baseBranch;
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
