import { Op } from 'sequelize';
import RuleSyncFile from '../../database/models/RuleSyncFile';
import Task from '../../database/models/Task';
import type { RuleConflictView, RuleConflictViews } from '../../../shared/validation/RuleSync';

/*
 * The user's open rule-sync conflicts (GET /rule-sync/conflicts, shared/validation/RuleSync.ts), each
 * with the two full texts the sync record kept when it filed the card (never the card's notes, which
 * cut them), oldest card first. Open means the card still waits on the owner; a decided, cancelled or
 * refiled conflict is not listed. Every query is scoped to `userId`, so another user's are never read.
 * Two queries; no git read, so the project's git state does not matter.
 */
export const listOpenConflicts = async (userId: number): Promise<RuleConflictViews> => {
  const records = await RuleSyncFile.findAll({
    where: {
      userId,
      conflictKind: 'conflict',
      conflictWithdrawn: false,
      conflictTaskId: { [Op.ne]: null },
    },
    order: [['conflictTaskId', 'ASC']],
  });
  const openTasks = await Task.findAll({
    where: {
      userId,
      id: records.map((record) => record.conflictTaskId).filter((id): id is number => id !== null),
      status: 'blocked',
      blockedBy: 'patrick',
    },
  });
  const openIds = new Set(openTasks.map((task) => task.id));
  const conflicts: Array<RuleConflictView> = [];
  for (const record of records) {
    if (record.conflictTaskId === null || !openIds.has(record.conflictTaskId)) continue;
    conflicts.push({
      taskId: record.conflictTaskId,
      projectId: record.projectId,
      path: record.path,
      hubText: record.conflictHubText,
      fileText: record.conflictFileText,
    });
  }
  return { conflicts };
};
