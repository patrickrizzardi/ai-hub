import type { Transaction } from 'sequelize';
import Agent from '../../database/models/Agent';
import Session from '../../database/models/Session';
import { LibraryError } from '../library';
import { sessionPlace } from './sessionPlace';
import { findOwned } from '../findOwned';

const REBIND_REFUSED_AGENT_PRESENT = 'This session still has its agent';
const REBIND_REFUSED_HANDED_OVER = 'This session was handed over to another session';
const REBIND_REFUSED_NO_PLACE = 'This session has no folder the new agent can run in';

export const assertCanRebind = async (
  userId: number,
  sessionId: string,
  agentId: number,
  transaction: Transaction,
): Promise<void> => {
  const session = await Session.findOne({
    where: { id: sessionId, userId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (session === null) throw new LibraryError('No such session', 'notFound');
  if (session.agentId !== null) throw new LibraryError(REBIND_REFUSED_AGENT_PRESENT, 'conflict');
  if (session.replacedBySessionId !== null) {
    throw new LibraryError(REBIND_REFUSED_HANDED_OVER, 'conflict');
  }
  await findOwned(
    Agent,
    { id: agentId, userId, transaction },
    () => new LibraryError('No such agent', 'notFound'),
  );
  if ((await sessionPlace(userId, agentId, session)) === null) {
    throw new LibraryError(REBIND_REFUSED_NO_PLACE, 'conflict');
  }
};
