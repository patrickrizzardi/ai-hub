import { matchesSearch } from '../../library/logic/libraryLists';
import type { SortColumn } from '../../library/logic/libraryLists';
import type { SessionView } from '../api/types';
import type { ContextFill } from './present';
import { contextOf } from './present';

export type SessionChip = 'all' | 'live' | 'failed' | 'stale' | 'idle';

/** A session with the names its row shows, so search and sort read what the user sees. */
export interface SessionRow {
  readonly session: SessionView;
  readonly agent: string;
  readonly project: string;
  readonly context: ContextFill | null;
  /** The agent the session is handed to, or null when it is not handed over. */
  readonly handedTo: string | null;
}

const isLive = (session: SessionView): boolean => session.state !== 'idle';

const chipMatches: Record<SessionChip, (session: SessionView) => boolean> = {
  all: () => true,
  live: isLive,
  failed: (session) =>
    !isLive(session) && (session.lastOutcome === 'failed' || session.lastOutcome === 'stalled'),
  stale: (session) => session.stale,
  idle: (session) => !isLive(session),
};

export const chipCount = (rows: ReadonlyArray<SessionRow>, chip: SessionChip): number =>
  rows.filter((row) => chipMatches[chip](row.session)).length;

export const filterRows = (
  rows: ReadonlyArray<SessionRow>,
  query: string,
  chip: SessionChip,
): Array<SessionRow> =>
  rows.filter(
    (row) =>
      chipMatches[chip](row.session) &&
      matchesSearch(query, row.session.title ?? '', row.agent, row.project),
  );

/** When a session last did anything: its run, else its last update. */
const recency = (session: SessionView): number =>
  Date.parse(session.lastRunAt ?? session.updatedAt);

export const sessionColumns: ReadonlyArray<SortColumn<SessionRow>> = [
  { key: 'recent', label: 'Recent', kind: 'number', value: (row) => recency(row.session) },
  { key: 'name', label: 'Name', kind: 'text', value: (row) => row.session.title ?? '' },
  {
    key: 'context',
    label: 'Context',
    kind: 'number',
    value: (row) => row.context?.percent ?? Number.NaN,
  },
];

export const rowOf = (
  session: SessionView,
  agent: string,
  project: string,
  handedTo: string | null,
): SessionRow => ({
  session,
  agent,
  project,
  context: contextOf(session),
  handedTo,
});
