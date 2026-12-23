import { Op } from 'sequelize';
import Task from '../../database/models/Task';
import TaskEvent from '../../database/models/TaskEvent';
import TaskVerification from '../../database/models/TaskVerification';

const LIVE_STATUSES = ['inProgress', 'needsReview', 'inReview', 'blocked'];

const FIX_FIRST =
  'Drive after the fixes: a failed or unfinished verification means more changes may follow, and every change needs a new drive.';

export const driveCardWarning = async (
  userId: number,
  sessionId: string,
): Promise<string | null> => {
  const lastMove = await TaskEvent.findOne({
    attributes: ['taskId'],
    where: {
      userId,
      actorSessionId: sessionId,
      toStatus: { [Op.in]: ['inProgress', 'needsReview', 'done'] },
    },
    order: [['id', 'DESC']],
  });
  const heldNow = await Task.findOne({
    attributes: ['id', 'status'],
    where: { userId, acceptedSessionId: sessionId, status: 'inProgress' },
    order: [['id', 'DESC']],
  });
  const taskId = heldNow?.id ?? lastMove?.taskId ?? null;
  if (taskId === null) return null;
  const card = await Task.findOne({
    attributes: ['id', 'status'],
    where: { userId, id: taskId, status: { [Op.in]: LIVE_STATUSES } },
  });
  if (card === null) return null;
  const rows = await TaskVerification.findAll({
    attributes: ['round', 'verdict'],
    where: { userId, taskId: card.id },
  });
  const latestRound = Math.max(0, ...rows.map((row) => row.round));
  const latest = rows.filter((row) => row.round === latestRound);
  if (latest.length === 0) {
    return card.status === 'inProgress'
      ? `Your card #${card.id} is still in progress and has not been finished or verified. ${FIX_FIRST}`
      : null;
  }
  if (latest.some((row) => row.verdict === null)) {
    return `Verification of your card #${card.id} is still running. ${FIX_FIRST}`;
  }
  if (latest.some((row) => row.verdict !== 'pass')) {
    return `Verification of your card #${card.id} did not pass on its latest finish. ${FIX_FIRST}`;
  }
  return card.status === 'inProgress'
    ? `Your card #${card.id} is back in progress after a passed verification, so new changes may be coming. ${FIX_FIRST}`
    : null;
};
