import type { SessionView } from '../api/types';

/**
 * Whether the owner started the session: it has no dispatcher of its own, or the owner handed it to
 * an agent above it (`handedTo`, whose parent link is that receiver). A verifier session is the
 * hub's, never the owner's. Read from the row's own dispatcher id, so a dispatcher that is retired
 * or not loaded still makes the session a dispatched one, and `dispatched` keeps one whose
 * dispatcher's row was deleted (its parent link is null then) out too. The top-level list holds exactly these
 * (GET /sessions?topLevel=true).
 */
export const isOwnerStarted = (session: SessionView): boolean =>
  (session.parentSessionId === null || session.handedTo !== null) &&
  !session.dispatched &&
  session.verifiesTaskId === null;
