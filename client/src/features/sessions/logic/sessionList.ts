import { ATTENTION } from '../../org/running/runStates';
import { runState } from '../../org/running/sessionTrees';
import { matchesSearch } from '../../library/logic/libraryLists';
import type { SortState } from '@/lib/sort';
import type { SortColumn } from '../../library/logic/libraryLists';
import type { SessionView } from '../api/types';
import type { ContextFill } from './present';
import { contextOf } from './present';

export type SessionChip = 'all' | 'live' | 'failed' | 'idle' | 'retired';

/** A session with the names its row shows, so search and sort read what the user sees. */
export interface SessionRow {
  readonly session: SessionView;
  readonly agent: string;
  readonly project: string;
  readonly context: ContextFill | null;
  /** The agent the session is handed to, or null when it is not handed over. */
  readonly handedTo: string | null;
  /**
   * The agent that dispatched the session, or null when nobody did, or when it is handed over
   * (`handedTo` says that instead).
   */
  readonly dispatchedBy: string | null;
}

// A retired session shows under Retired and under no other filter, All included.
// Live is the server's `active` flag (a run open, an agent under it running, or the owner awaited);
// Idle is its complement, so nothing that glows ever shows as idle.
// Failed goes by the session's own state, as before.
const chipMatches: Record<SessionChip, (row: SessionRow) => boolean> = {
  all: ({ session }) => !session.retired,
  live: ({ session }) => !session.retired && session.active,
  failed: ({ session }) =>
    !session.retired &&
    session.state === 'idle' &&
    (session.lastOutcome === 'failed' || session.lastOutcome === 'stalled'),
  idle: ({ session }) => !session.retired && !session.active,
  retired: ({ session }) => session.retired,
};

export const chipCount = (rows: ReadonlyArray<SessionRow>, chip: SessionChip): number =>
  rows.filter((row) => chipMatches[chip](row)).length;

export const filterRows = (
  rows: ReadonlyArray<SessionRow>,
  query: string,
  chip: SessionChip,
): Array<SessionRow> =>
  rows.filter(
    (row) =>
      chipMatches[chip](row) &&
      matchesSearch(query, { id: row.session.id }, row.session.title ?? '', row.agent, row.project),
  );

/** When a session last did anything: its run, else its last update. */
const recency = (session: SessionView): number =>
  Date.parse(session.lastRunAt ?? session.updatedAt);

/**
 * How much a session wants a look, high first: 2 while a run is open (`run`, or `wait` on agents
 * it dispatched) or an agent below it is running (`agentsRunning`), 1 when it needs you (`ownerWait`,
 * or `ATTENTION`), else 0. A session with a parent is dispatched, as the Running view reads it.
 */
const runningTier = ({ session }: SessionRow): 0 | 1 | 2 => {
  const state = runState(session, session.parentSessionId !== null);
  if (state === 'run' || state === 'wait' || session.agentsRunning > 0) {
    return 2;
  }
  return session.ownerWait !== null || ATTENTION.has(state) ? 1 : 0;
};

const newestFirst = (left: SessionRow, right: SessionRow): number =>
  recency(right.session) - recency(left.session);

export const sessionColumns: ReadonlyArray<SortColumn<SessionRow>> = [
  { key: 'recent', label: 'Recent', kind: 'number', value: (row) => recency(row.session) },
  { key: 'name', label: 'Name', kind: 'text', value: (row) => row.session.title ?? '' },
  {
    key: 'context',
    label: 'Context',
    kind: 'number',
    value: (row) => row.context?.percent ?? Number.NaN,
  },
  {
    key: 'running',
    label: 'Running',
    kind: 'number',
    value: runningTier,
    tieBreak: newestFirst,
  },
];

/** The list's order when opened: running sessions, then those needing you, then the rest. */
export const defaultSessionSort: SortState = { key: 'running', direction: 'desc' };

export const rowOf = (
  session: SessionView,
  names: Pick<SessionRow, 'agent' | 'project' | 'handedTo' | 'dispatchedBy'>,
): SessionRow => ({ session, ...names, context: contextOf(session) });
