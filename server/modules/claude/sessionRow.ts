import { Op } from 'sequelize';
import Session from '../../database/models/Session';
import { TurnError } from './runError';

/*
 * The session row a turn runs against (execute.ts startTurn): claimed as the turn starts, and
 * marked once the session's context nudge has gone.
 */

/*
 * The caller mints the id, so an existing row may belong to another user. Refused before the
 * transcript loads, worded as the hub's "not found" so a probe learns nothing about which ids
 * exist. A session of the caller's runs on whichever account this turn resolved, which is written
 * on its row (not updatedAt: the turn's end bumps that), so the account may change from one turn
 * to the next. Answers the row: whether the session has been sent its context nudge before
 * (sessions.contextNudgedAt), and the project whose secrets and toolchains the agent gets.
 */
export const claimSession = async (session: {
  id: string;
  userId: number;
  accountId: number;
}): Promise<Session> => {
  const [row] = await Session.findOrCreate({
    where: { id: session.id },
    defaults: { id: session.id, userId: session.userId, accountId: session.accountId },
  });
  if (row.userId !== session.userId) throw new TurnError('No such session', { kind: 'unknown' });
  if (row.accountId !== session.accountId) {
    await row.update({ accountId: session.accountId }, { silent: true });
  }
  return row;
};

// Records that the session's context nudge at `level` has gone, so no later run sends it again (runWatch.ts).
// A failure is logged and the nudge may then be sent once more; it never fails the run.
export const markContextNudged = async (sessionId: string, level: number): Promise<void> => {
  try {
    await Session.update(
      { contextNudgedAt: new Date() },
      { where: { id: sessionId, contextNudgedAt: null }, silent: true },
    );
    await Session.update(
      { contextNudgedLevel: level },
      {
        where: {
          id: sessionId,
          [Op.or]: [{ contextNudgedLevel: null }, { contextNudgedLevel: { [Op.lt]: level } }],
        },
        silent: true,
      },
    );
  } catch (error) {
    console.error(`Session ${sessionId}: recording the context nudge failed`, error);
  }
};
