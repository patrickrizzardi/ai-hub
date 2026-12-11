import { Op, literal } from 'sequelize';
import TaskVerification from '../../database/models/TaskVerification';
import { endedWithoutVerdict } from '../board/verify';

/*
 * The verifier launches waiting for a place under the running-agents limits (verifiers.ts): rows of
 * taskVerifications with no verdict, a launch text (migration 162) and no session yet. The rows are
 * the queue, so a hub restart loses nothing. A launch leaves it when its session is created, or
 * when its round is ended here or by verifiers.ts.
 */

const NO_SESSION_YET = literal(`(SELECT "id" FROM "sessions")`);

export const queuedVerifications = async (
  userId: number | null = null,
): Promise<Array<TaskVerification>> =>
  TaskVerification.findAll({
    where: {
      verdict: { [Op.is]: null },
      launchText: { [Op.ne]: null },
      sessionId: { [Op.notIn]: NO_SESSION_YET },
      ...(userId === null ? {} : { userId }),
    },
    order: [['id', 'ASC']],
  });

export const usersWithQueuedVerifications = async (): Promise<Array<number>> => [
  ...new Set((await queuedVerifications()).map((row) => row.userId)),
];

/*
 * Ends the waiting launches of the leads given ('all': of the user's every lead) as ending without a
 * verdict, the way a Kill ends a verifier that was running: nothing is left to start, and the card
 * goes to its lead.
 */
export const endQueuedVerifiersOf = async (
  userId: number,
  leadSessionIds: ReadonlyArray<string> | 'all',
): Promise<void> => {
  const queued = await queuedVerifications(userId);
  await Promise.all(
    queued
      .filter((row) => leadSessionIds === 'all' || leadSessionIds.includes(row.leadSessionId ?? ''))
      .map(async (row) => endedWithoutVerdict(row.sessionId, 'it was killed before it started')),
  );
};
