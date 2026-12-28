import * as v from 'valibot';
import Session from '../../database/models/Session';
import { SessionEditBodySchema } from '../../../shared/validation/Session';
import type { SessionView } from '../../../shared/validation/Session';
import { sequelize } from '../../database/models';
import { clearHoldsOfRetired } from './pause';
import {
  observerSessionsOf,
  retireSessions,
  reviveObserversOf,
  sessionsToRetireBelow,
} from './retireCascade';
import { assertCanRebind } from './sessionRebind';
import { findSession, ownedSession, publishSessionsUpdated } from './sessions';

/*
 * The owner's edit of their own session (PATCH /api/v1/sessions/:id): a new name, and setting it
 * aside (retired) or bringing it back. Both are the owner's bookkeeping and nothing else reads
 * them: a retired session keeps its runs, its place in the org's trees and its reports, and the
 * owner's next message to it clears the flag (dispatch.ts revive), where a hub or agent message leaves it. Retiring a session ends every hold on it
 * (pause.ts clearHoldsOfRetired) and retires every session below it, at any depth, in the same
 * transaction (and the observer sessions watching it, retireCascade.ts), or is refused with nothing changed while one of them has a run going
 * (retireCascade.ts). Bringing a session back brings back only that session and the observer sessions watching it. The name is what later turns run under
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
  const below = body.retired === true ? await sessionsToRetireBelow(userId, session.id) : [];
  const changed = await sequelize.transaction(async (transaction) => {
    if (body.agentId !== undefined) {
      await assertCanRebind(userId, session.id, body.agentId, transaction);
    }
    await Session.update(
      {
        ...(body.agentId === undefined ? {} : { agentId: body.agentId }),
        ...(body.title === undefined ? {} : { title: body.title }),
        ...(body.retired === undefined ? {} : { retired: body.retired }),
      },
      { where: { id: session.id, userId }, silent: true, transaction },
    );
    if (body.retired === false) {
      return reviveObserversOf(userId, session.id, transaction);
    }
    const observers =
      body.retired === true ? await observerSessionsOf(userId, session.id, transaction) : [];
    return retireSessions(userId, [...below, ...observers], transaction);
  });
  // a retired session holds nothing: its holds end and what it held is dropped (migration 126)
  if (body.retired === true) {
    for (const id of [session.id, ...changed]) await clearHoldsOfRetired(userId, id);
  }
  publishSessionsUpdated(userId, [session.id, ...changed]);
  return findSession(userId, session.id);
};
