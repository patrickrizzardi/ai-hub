import * as v from 'valibot';
import { Op } from 'sequelize';
import SessionRequest from '../../database/models/SessionRequest';
import {
  SESSION_REQUESTS_DEFAULT_LIMIT,
  SessionRequestsQuerySchema,
} from '../../../shared/validation/SessionRequest';
import type {
  SessionRequests,
  SessionRequestView,
} from '../../../shared/validation/SessionRequest';
import { ownedSession } from './sessions';

/*
 * A session's API requests with their cache numbers (claude/requestLog.ts), for a view that shows
 * where a session's prompt cache missed: GET /api/v1/sessions/:id/requests. Read only, oldest
 * first, paged by row id (`after` is the last id the client holds), which within a session is time
 * order (migration 33). The session must be the user's own.
 */

const toView = (row: SessionRequest): SessionRequestView => ({
  id: row.id,
  runId: row.runId,
  requestIndex: row.requestIndex,
  model: row.model,
  cliVersion: row.cliVersion,
  inputTokens: row.inputTokens,
  outputTokens: row.outputTokens,
  cacheReadTokens: row.cacheReadTokens,
  cacheCreationTokens: row.cacheCreationTokens,
  cacheCreation5mTokens: row.cacheCreation5mTokens,
  cacheCreation1hTokens: row.cacheCreation1hTokens,
  missTokens: row.missTokens,
  missExpected: row.missExpected,
  missAlarm: row.missAlarm,
  createdAt: row.createdAt.toISOString(),
});

// The user's own session, or notFound; invalid paging input then throws ValiError (400).
export const findSessionRequests = async (
  userId: number,
  sessionId: string,
  input: unknown,
): Promise<SessionRequests> => {
  const session = await ownedSession(userId, sessionId);
  const { limit = SESSION_REQUESTS_DEFAULT_LIMIT, after = 0 } = v.parse(
    SessionRequestsQuerySchema,
    input,
  );
  const rows = await SessionRequest.findAll({
    where: { sessionId: session.id, id: { [Op.gt]: after } },
    order: [['id', 'ASC']],
    limit,
  });
  return { requests: rows.map(toView) };
};
