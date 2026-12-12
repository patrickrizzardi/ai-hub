import { isListedRow } from '../../../shared/utils/sessionList';
import type { SessionLookup } from '../../../shared/utils/sessionList';
import Session from '../../database/models/Session';

/*
 * Whether the owner's session list shows the session as a row of its own, by the rule the client
 * draws the list with (shared/utils/sessionList.ts). The rule walks the dispatchers above the
 * session, so they are read first, one row at a time, up to the top or to a dispatcher that is gone
 * (a visited set ends a loop). A session that does not exist is no row. A verifier session is
 * never named here (the hub starts it, and no caller of this asks for it), so its card is null.
 * O(depth) queries and memory.
 */
export const isListedSession = async (userId: number, sessionId: string): Promise<boolean> => {
  const session = await Session.findOne({ where: { id: sessionId, userId } });
  if (session === null) return false;
  const above = new Map<string, Session>();
  let next = session.parentSessionId;
  while (next !== null && next !== session.id && !above.has(next)) {
    const dispatcher = await Session.findOne({ where: { id: next, userId } });
    if (dispatcher === null) break;
    above.set(dispatcher.id, dispatcher);
    next = dispatcher.parentSessionId;
  }
  const lookup: SessionLookup = (id) => above.get(id);
  return isListedRow(
    {
      id: session.id,
      parentSessionId: session.parentSessionId,
      projectId: session.projectId,
      handedTo: session.handedOver ? session.parentSessionId : null,
      dispatched: session.originalBrief !== null,
      verifiesTaskId: null,
      mode: session.mode,
    },
    lookup,
  );
};
