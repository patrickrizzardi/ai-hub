import * as v from 'valibot';
import Session from '../../database/models/Session';
import { SessionEditBodySchema } from '../../../shared/validation/Session';
import type { SessionView } from '../../../shared/validation/Session';
import { clearHoldsOfRetired } from './pause';
import { findSession, ownedSession, publishSessionUpdated } from './sessions';

/*
 * The owner's edit of their own session (PATCH /api/v1/sessions/:id): a new name, and setting it
 * aside (retired) or bringing it back. Both are the owner's bookkeeping and nothing else reads
 * them: a retired session keeps its runs, its place in the org's trees and its reports, and the
 * owner's next message to it clears the flag (dispatch.ts revive), where a hub or agent message leaves it. Retiring a session ends every hold on it
 * (pause.ts clearHoldsOfRetired). The name is what later turns run under
 * (dispatch.ts continueSession reads it from the row). The write leaves updatedAt alone, since
 * updatedAt is the session's last activity, and the fresh view is pushed to the owner's clients
 * (sessions.ts publishSessionUpdated) as well as answered. An invalid body throws ValiError (400).
 */
export const editSession = async (
  userId: number,
  sessionId: string,
  input: unknown,
): Promise<SessionView> => {
  const body = v.parse(SessionEditBodySchema, input);
  const session = await ownedSession(userId, sessionId);
  await Session.update(
    {
      ...(body.title === undefined ? {} : { title: body.title }),
      ...(body.retired === undefined ? {} : { retired: body.retired }),
    },
    { where: { id: session.id, userId }, silent: true },
  );
  // a retired session holds nothing: its holds end and what it held is dropped (migration 126)
  if (body.retired === true) await clearHoldsOfRetired(userId, session.id);
  publishSessionUpdated(userId, session.id);
  return findSession(userId, session.id);
};
