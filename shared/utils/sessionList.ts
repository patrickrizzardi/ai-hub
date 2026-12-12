/*
 * Which sessions the owner's session list shows as a row of their own: the one rule, used by the
 * client to draw the list and by the server to decide which new sessions the autoNameSessions
 * setting names (modules/sessions/sessionNamer.ts). Pure: session facts in, a verdict out.
 *
 * Two lists show rows:
 *  - the top-bar list shows the sessions the owner started (isOwnerStarted);
 *  - a project's tab shows the highest session of the project, one with no session of that project
 *    anywhere above it (isProjectLead), since a project's leads are mostly dispatched ones.
 * A session shown in either list is a row the owner sees (isListedRow); the ones below a row in the
 * tree are not.
 */

import type { SessionMode } from '../validation/Session';

// What the rule reads of a session; a SessionView (shared/validation/Session.ts) has all of it.
export interface ListedSessionFacts {
  id: string;
  parentSessionId: string | null;
  projectId: number | null;
  // the receiver the owner handed the session to; null for any other session
  handedTo: string | null;
  // true when an agent dispatched it (its brief is kept even once the dispatcher's row is gone)
  dispatched: boolean;
  // the card a verifier session checks; null for any other session
  verifiesTaskId: number | null;
  // an observer session has no dispatcher but is listed under what it watches, never as a row of
  // its own (observes in shared/validation/Session.ts); a rolled-over earlier one has no link left
  mode: SessionMode;
}

// Finds a session by id among the ones known; undefined for one that is deleted or not loaded.
export type SessionLookup = (
  id: string,
) => Pick<ListedSessionFacts, 'id' | 'parentSessionId' | 'projectId'> | undefined;

/**
 * Whether the owner started the session: it has no dispatcher of its own, or the owner handed it to
 * an agent above it (`handedTo`, whose parent link is that receiver). A verifier session is the
 * hub's, never the owner's, and an observer session is listed under the session it watches. Read from the row's own dispatcher id, so a dispatcher that is retired
 * or not loaded still makes the session a dispatched one, and `dispatched` keeps one whose
 * dispatcher's row was deleted (its parent link is null then) out too. The top-level list holds
 * exactly these (GET /sessions?topLevel=true). O(1) time and memory.
 */
export const isOwnerStarted = (
  session: Pick<
    ListedSessionFacts,
    'parentSessionId' | 'handedTo' | 'dispatched' | 'verifiesTaskId' | 'mode'
  >,
): boolean =>
  (session.parentSessionId === null || session.handedTo !== null) &&
  !session.dispatched &&
  session.verifiesTaskId === null &&
  session.mode !== 'observe';

/**
 * Whether any dispatcher above `session`, as far up as `lookup` finds them, runs in `projectId`. A
 * dispatcher that `lookup` does not find ends the walk, and a visited set ends it on a dispatch
 * loop in the rows. O(depth) time and memory.
 */
export const hasAncestorIn = (
  session: Pick<ListedSessionFacts, 'id' | 'parentSessionId'>,
  projectId: number,
  lookup: SessionLookup,
): boolean => {
  const seen = new Set<string>([session.id]);
  const dispatcherOf = (
    below: Pick<ListedSessionFacts, 'parentSessionId'>,
  ): ReturnType<SessionLookup> =>
    below.parentSessionId === null ? undefined : lookup(below.parentSessionId);
  let above = dispatcherOf(session);
  while (above !== undefined && !seen.has(above.id)) {
    if (above.projectId === projectId) {
      return true;
    }
    seen.add(above.id);
    above = dispatcherOf(above);
  }
  return false;
};

/**
 * Whether the project's tab lists the session: it is in the project, is not a verifier session (the
 * hub started it for a card, so nobody talks to it as a lead), and no session of the project is
 * anywhere above it. So the highest session in the project shows whatever sits above it in another
 * project or in none, and nothing below it shows. O(depth) time and memory.
 */
export const isProjectLead = (
  session: Pick<ListedSessionFacts, 'id' | 'parentSessionId' | 'projectId' | 'verifiesTaskId'>,
  projectId: number,
  lookup: SessionLookup,
): boolean =>
  session.projectId === projectId &&
  session.verifiesTaskId === null &&
  !hasAncestorIn(session, projectId, lookup);

/**
 * Whether the session is a row the owner sees in a session list: one the owner started (top-bar
 * list) or the highest of its project (that project's tab). O(depth) time and memory.
 */
export const isListedRow = (session: ListedSessionFacts, lookup: SessionLookup): boolean =>
  isOwnerStarted(session) ||
  (session.projectId !== null && isProjectLead(session, session.projectId, lookup));
