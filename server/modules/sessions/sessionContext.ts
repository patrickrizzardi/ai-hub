import type { ContextBreakdown } from '../../../shared/validation/ContextBreakdown';
import { buildContextBreakdown } from '../claude/context/contextBreakdown';
import { findAgent } from '../library/agents';
import { LibraryError } from '../library/errors';
import { unwrapNote } from '../notes/errors';
import { scratchPath } from '../projects/workspace';
import { ownedSession } from './sessions';

/*
 * A session's context breakdown: GET /api/v1/sessions/:id/context-breakdown. The shape is the
 * agent's own (shared/validation/ContextBreakdown.ts), with the org chart blocks and the hub tools
 * the session stored when its last message arrived in place of what the chart says now
 * (context/lineContext.ts, org/reach.ts grantedHubTools), so a chart edit made since shows here
 * from the session's next message. Everything else in it is read from the agent as it is now, with
 * the rules and runbooks of the project the session is in (loadContext.ts). A session started with no project is
 * counted in its scratch folder, the folder its runs work in, instead of its agent's project folders.
 * The session must be the user's own.
 */
export const findSessionContext = async (userId: number, id: string): Promise<ContextBreakdown> => {
  const session = await ownedSession(userId, id);
  if (session.agentId === null) {
    throw new LibraryError("This session's agent no longer exists", 'notFound');
  }
  // a failed read of the context rows is thrown as the database's own error, which onError logs
  return unwrapNote(
    await buildContextBreakdown(await findAgent(userId, session.agentId), session.grantedHubTools, {
      projectId: session.projectId,
      lineContext: session.lineContext,
      ...(session.noProject ? { scratchFolder: scratchPath(session.id) } : {}),
    }),
  );
};
