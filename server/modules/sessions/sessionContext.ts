import type { ContextBreakdown } from '../../../shared/validation/ContextBreakdown';
import { buildContextBreakdown } from '../claude/context/contextBreakdown';
import { findAgent } from '../library/agents';
import { LibraryError } from '../library/errors';
import { scratchPath } from '../projects/workspace';
import { ownedSession } from './sessions';

/*
 * A session's context breakdown: GET /api/v1/sessions/:id/context-breakdown. The shape is the
 * agent's own (shared/validation/ContextBreakdown.ts), with the org chart blocks and the hub tools
 * the session stored when it started in place of what the chart says now (context/lineContext.ts,
 * org/reach.ts grantedHubTools), so a chart edit made after the start does not show here. Everything else in it is still read from the
 * agent as it is now: the hub does not yet record a session's rules, runbooks and definition (see
 * the resumed-session entry in .claude/plans/parked.md). A session started with no project is
 * counted in its scratch folder, the folder its runs work in, instead of its agent's project folders.
 * The session must be the user's own.
 */
export const findSessionContext = async (userId: number, id: string): Promise<ContextBreakdown> => {
  const session = await ownedSession(userId, id);
  if (session.agentId === null) {
    throw new LibraryError("This session's agent no longer exists", 'notFound');
  }
  return buildContextBreakdown(
    await findAgent(userId, session.agentId),
    session.grantedHubTools,
    session.lineContext,
    session.noProject ? scratchPath(session.id) : undefined,
  );
};
