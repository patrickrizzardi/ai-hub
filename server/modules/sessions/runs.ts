import * as v from 'valibot';
import { Op } from 'sequelize';
import Run from '../../database/models/Run';
import { SESSION_RUNS_DEFAULT_LIMIT, SessionRunsQuerySchema } from '../../../shared/validation/Run';
import type { RunView, SessionRuns } from '../../../shared/validation/Run';
import { ownedSession } from './sessions';

/*
 * A session's runs with how each ended (runLog.ts), for a view of its history:
 * GET /api/v1/sessions/:id/runs. Read only, newest first, paged by row id (`after` is the id of the
 * oldest run the client holds), which within a session is start order (migration 34). The session
 * must be the user's own.
 */

const toView = (row: Run): RunView => ({
  id: row.id,
  runId: row.runId,
  startedAt: row.startedAt.toISOString(),
  endedAt: row.endedAt?.toISOString() ?? null,
  // never below 0, should the clock have stepped back while the run went
  runMs: row.endedAt === null ? null : Math.max(0, row.endedAt.getTime() - row.startedAt.getTime()),
  outcome: row.outcome,
  error: row.error,
  errorKind: row.errorKind,
  reply: row.reply,
  replyTruncated: row.replyTruncated,
});

// The user's own session, or notFound; invalid paging input then throws ValiError (400).
export const findSessionRuns = async (
  userId: number,
  sessionId: string,
  input: unknown,
): Promise<SessionRuns> => {
  const session = await ownedSession(userId, sessionId);
  const { limit = SESSION_RUNS_DEFAULT_LIMIT, after } = v.parse(SessionRunsQuerySchema, input);
  const rows = await Run.findAll({
    where: {
      sessionId: session.id,
      ...(after === undefined ? {} : { id: { [Op.lt]: after } }),
    },
    order: [['id', 'DESC']],
    limit,
  });
  return { runs: rows.map(toView) };
};
