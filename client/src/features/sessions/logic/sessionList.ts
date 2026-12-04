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
  /** Whether the session runs itself or any agent below it does (`liveSessionIds`). */
  readonly live: boolean;
}

/**
 * The ids of the sessions that are live: not idle themselves, or with a live session below them
 * through `parentSessionId`, at any depth. The one rule the Live chip and the row's pulsing dot
 * both read. Each live session marks its chain of dispatchers; a visited set ends the walk on a
 * parent loop. O(n * depth) time, O(n) memory.
 */
export const liveSessionIds = (sessions: ReadonlyArray<SessionView>): Set<string> => {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const live = new Set<string>();
  for (const session of sessions) {
    if (session.state === 'idle') {
      continue;
    }
    const visited = new Set<string>();
    let current: SessionView | undefined = session;
    while (current !== undefined && !visited.has(current.id)) {
      visited.add(current.id);
      live.add(current.id);
      current = current.parentSessionId === null ? undefined : byId.get(current.parentSessionId);
    }
  }
  return live;
};

// A retired session shows under Retired and under no other filter, All included.
// Idle is the complement of Live: a session with a live agent under it never shows as idle.
// Failed goes by the session's own state, as before.
const chipMatches: Record<SessionChip, (row: SessionRow) => boolean> = {
  all: ({ session }) => !session.retired,
  live: ({ session, live }) => !session.retired && live,
  failed: ({ session }) =>
    !session.retired &&
    session.state === 'idle' &&
    (session.lastOutcome === 'failed' || session.lastOutcome === 'stalled'),
  idle: ({ session, live }) => !session.retired && !live,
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
 * it dispatched) or an agent below it is live (`liveSessionIds`), 1 when it needs you (`ATTENTION`), else 0. A session with a parent is
 * dispatched, as the Running view reads it.
 */
const runningTier = ({ session, live }: SessionRow): 0 | 1 | 2 => {
  if (live) {
    return 2;
  }
  const state = runState(session, session.parentSessionId !== null);
  if (state === 'run' || state === 'wait') {
    return 2;
  }
  return ATTENTION.has(state) ? 1 : 0;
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
  names: Pick<SessionRow, 'agent' | 'project' | 'handedTo' | 'dispatchedBy' | 'live'>,
): SessionRow => ({ session, ...names, context: contextOf(session) });
