import { Op } from 'sequelize';
import Project from '../../database/models/Project';
import RuleSyncFile from '../../database/models/RuleSyncFile';
import Task from '../../database/models/Task';
import type { RuleConflictView, RuleConflictViews } from '../../../shared/validation/RuleSync';
import { repoProjectFrom } from '../worktrees/project';
import { labelOfConflictTitle } from './conflicts';
import { baseOf } from './sync';

/*
 * The user's open rule-sync conflicts (GET /rule-sync/conflicts, shared/validation/RuleSync.ts), each
 * with the two full texts the sync record kept when it filed the card (never the card's notes, which
 * cut them), oldest card first. Open means the card still waits on the owner; a decided, cancelled or
 * refiled conflict is not listed. Every query is scoped to `userId`, so another user's are never read.
 * O(conflicts + projects) queries and one git read per project with a conflict.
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
  const projects = await Project.findAll({
    where: { userId, id: [...new Set(records.map((record) => record.projectId))] },
  });
  // a project that is not ready, or has no default branch to name, lists no conflict
  const branchOfProject = new Map<number, string>();
  await Promise.all(
    projects
      .filter((project) => project.status === 'ready' && project.hubCheckout)
      .map(async (project) => {
        const base = await baseOf(repoProjectFrom(project));
        if (base !== null) branchOfProject.set(project.id, base.branch);
      }),
  );
  const conflicts: Array<RuleConflictView> = [];
  for (const task of openTasks) {
    const record = records.find((one) => one.conflictTaskId === task.id);
    const defaultBranch = record === undefined ? undefined : branchOfProject.get(record.projectId);
    if (record === undefined || defaultBranch === undefined) continue;
    conflicts.push({
      taskId: task.id,
      projectId: record.projectId,
      path: record.path,
      label: labelOfConflictTitle(task.title),
      defaultBranch,
      hubText: record.conflictHubText,
      fileText: record.conflictFileText,
    });
  }
  return { conflicts };
};
