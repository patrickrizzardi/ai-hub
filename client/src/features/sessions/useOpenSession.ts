import { useMemo } from 'react';

import { observersOf } from './logic/observers';
import { useSession, useSessions, useSessionTree } from './api/queries';
import type { SessionTreeEntry, SessionView } from './api/types';

export interface OpenSession {
  /** The open session as the freshest cache holds it; undefined until one has loaded. */
  readonly session: SessionView | undefined;
  /** The session and everything below it, once loaded. */
  readonly entries: ReadonlyArray<SessionTreeEntry> | undefined;
  /** Why it could not be opened, when it could not. */
  readonly failure: string | null;
  /** The sessions to follow over the socket: every one in the open tree, and its observers'. */
  readonly follow: ReadonlyArray<string>;
}

/**
 * The session the page is open on, read from whichever cache holds it freshest: its tree entry
 * (which a pushed row swaps), else the top-level list, else its own GET for a session that list
 * does not hold, such as an agent opened full-width.
 */
export const useOpenSession = (id: string | null): OpenSession => {
  const sessions = useSessions();
  const tree = useSessionTree(id);
  const listed = sessions.data?.find((session) => session.id === id);
  const fetched = useSession(listed === undefined ? id : null);
  const entries = tree.data;
  const follow = useMemo(() => {
    if (entries !== undefined) {
      return [
        ...entries.map((entry) => entry.id),
        ...observersOf(entries).map((observer) => observer.sessionId),
      ];
    }
    return id === null ? [] : [id];
  }, [entries, id]);
  return {
    session: entries?.find((entry) => entry.id === id) ?? listed ?? fetched.data,
    entries,
    failure: tree.error?.message ?? fetched.error?.message ?? null,
    follow,
  };
};
