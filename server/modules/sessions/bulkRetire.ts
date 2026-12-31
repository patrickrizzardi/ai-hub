import * as v from 'valibot';
import { sequelize } from '../../database/models';
import { SessionBulkRetireBodySchema } from '../../../shared/validation/Session';
import type { SessionBulkRetireResult } from '../../../shared/validation/Session';
import { LibraryError } from '../library';
import { clearHoldsOfRetired } from './pause';
import {
  observerSessionsOf,
  retireSessions,
  reviveSessions,
  sessionsToRetireBelow,
} from './retireCascade';
import {
  findSessionViews,
  NO_SUCH_SESSION,
  ownedSession,
  ownedSessionIds,
  publishSessionsUpdated,
} from './sessions';

type Refusal = SessionBulkRetireResult['refused'][number];

const retireWithCascade = async (userId: number, sessionId: string): Promise<Array<string>> => {
  const session = await ownedSession(userId, sessionId);
  const below = await sessionsToRetireBelow(userId, session.id);
  const changed = await sequelize.transaction(async (transaction) => {
    const observers = await observerSessionsOf(userId, session.id, transaction);
    return retireSessions(userId, [session.id, ...below, ...observers], transaction);
  });
  for (const id of changed) await clearHoldsOfRetired(userId, id);
  return changed;
};

const refusalOf = (sessionId: string, error: unknown): Refusal => {
  if (error instanceof LibraryError) return { sessionId, reason: error.message };
  throw error;
};

export const bulkRetireSessions = async (
  userId: number,
  input: unknown,
): Promise<SessionBulkRetireResult> => {
  const body = v.parse(SessionBulkRetireBodySchema, input);
  const ids = [...new Set(body.ids.map((id) => id.toLowerCase()))];
  const refused: Array<Refusal> = [];
  const changedIds = new Set<string>();
  if (body.retired) {
    for (const id of ids) {
      try {
        for (const changedId of await retireWithCascade(userId, id)) changedIds.add(changedId);
      } catch (error) {
        refused.push(refusalOf(id, error));
      }
    }
  } else {
    const owned = new Set(await ownedSessionIds(userId, ids));
    for (const id of ids) {
      if (!owned.has(id)) refused.push({ sessionId: id, reason: NO_SUCH_SESSION });
    }
    for (const id of await reviveSessions(userId, [...owned])) changedIds.add(id);
  }
  publishSessionsUpdated(userId, [...changedIds]);
  return { changed: await findSessionViews(userId, [...changedIds]), refused };
};
