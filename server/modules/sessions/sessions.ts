import Session from '../../database/models/Session';
import type { SessionView } from '../../../shared/validation/Session';
import { LibraryError } from '../library/errors';

/*
 * A user's sessions, read. Every read is scoped to the caller: a session that is someone else's
 * and one that does not exist answer the same 'notFound' with the same message, so a probe learns
 * nothing about which ids exist. Sessions are created only by a dispatch (dispatch.ts), never
 * through REST.
 */

const notFound = (): LibraryError => new LibraryError('No such session', 'notFound');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toView = (session: Session): SessionView => ({
  id: session.id,
  title: session.title,
  agentId: session.agentId,
  projectId: session.projectId,
  parentSessionId: session.parentSessionId,
  contextTokens: session.contextTokens,
  contextWindow: session.contextWindow,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
});

// The row of a session the user owns, or notFound. The id is checked for shape first, because the
// column is a uuid and anything else would reach Postgres as a cast error.
export const ownedSession = async (userId: number, id: string): Promise<Session> => {
  if (!UUID.test(id)) throw notFound();
  const session = await Session.findOne({ where: { id, userId } });
  if (session === null) throw notFound();
  return session;
};

// Newest activity first; updatedAt is bumped by every finished turn.
export const findAllSessions = async (userId: number): Promise<Array<SessionView>> =>
  (await Session.findAll({ where: { userId }, order: [['updatedAt', 'DESC']] })).map(toView);

export const findSession = async (userId: number, id: string): Promise<SessionView> =>
  toView(await ownedSession(userId, id));
