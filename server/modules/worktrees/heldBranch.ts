import { Op } from 'sequelize';
import Worktree from '../../database/models/Worktree';
import { liveWorktreeStatuses } from '../../../shared/validation/Worktree';
import { WorktreeError } from './errors';
import type { Loss } from './lifecycle';
import { isWorktreePath } from './paths';

export interface HolderTools {
  exists: (path: string) => Promise<boolean>;
  assessLoss: (row: Worktree) => Promise<Loss>;
  removeWorktree: (
    row: Worktree,
    reason: 'removed',
    limits: { notWhileRunning: boolean },
  ) => Promise<Worktree>;
}

export interface BranchOfProject {
  userId: number;
  projectId: number;
  branch: string;
}

const holdersOf = async ({
  userId,
  projectId,
  branch,
}: BranchOfProject): Promise<Array<Worktree>> =>
  Worktree.findAll({
    where: { userId, projectId, branch, status: { [Op.in]: [...liveWorktreeStatuses] } },
  });

export const closeGoneHolders = async (
  taken: BranchOfProject,
  tools: HolderTools,
): Promise<Map<number, string>> => {
  const kept = new Map<number, string>();
  for (const holder of await holdersOf(taken)) {
    if (!isWorktreePath(holder.path) || (await tools.exists(holder.path))) continue;
    try {
      await tools.removeWorktree(holder, 'removed', { notWhileRunning: true });
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error;
      kept.set(holder.id, error.message);
    }
  }
  return kept;
};

export const holderRefusal = async (
  taken: BranchOfProject,
  tools: HolderTools,
  keptBecause: Map<number, string>,
): Promise<WorktreeError> => {
  const [holder] = await holdersOf(taken);
  if (holder === undefined) {
    return new WorktreeError(
      `The branch ${taken.branch} was taken by another worktree of this project while this one was made, or this session got one meanwhile. Try again.`,
    );
  }
  const who =
    holder.sessionId === null
      ? "a worktree of the owner's own"
      : `another session's worktree, session ${holder.sessionId}`;
  const state = (await tools.exists(holder.path))
    ? 'its folder is still there'
    : `its folder is gone, but it was kept: ${keptBecause.get(holder.id) ?? (await tools.assessLoss(holder)).lost ?? 'it is held by a removal under way'}`;
  return new WorktreeError(
    `The branch ${taken.branch} is already checked out in ${who} (${state}). Pick another branch name, or have that session remove its worktree (worktree_remove) first.`,
  );
};
