import type { UseQueryResult } from '@tanstack/react-query';
import type { WorktreeChangesView, WorktreePublishView } from '@shared/validation/Worktree';

import type { PushBranch } from './components/PublishControls';
import { usePublishStatus, usePushBranch, useWorktreeChanges } from './api/queries';
import type { WorktreeRow } from './logic/worktrees';

export interface TargetGit {
  readonly changes: UseQueryResult<WorktreeChangesView>;
  /** How many files the target holds uncommitted; 0 until its changes are read. */
  readonly files: number;
  readonly push: PushBranch;
  /** The target's branch against GitHub; null for a project with no GitHub repository. */
  readonly published: WorktreePublishView | null;
}

/** The git reads and the push for the worktree Commit… and Push act on. */
export const useTargetGit = (target: WorktreeRow | null, visible: boolean): TargetGit => {
  const worktreeId = target?.worktree.id ?? 0;
  // the same read the Editor tab's count makes (useEditorWorktrees re-reads it when the live feed
  // says the target's files changed), so this one needs no trigger of its own
  const changes = useWorktreeChanges(target === null ? null : worktreeId, undefined);
  // only the owner's own worktrees have a git group: agents push their own
  const publish = usePublishStatus(worktreeId, target !== null, visible);
  const push = usePushBranch(worktreeId);
  return {
    changes,
    files: changes.data?.files.length ?? 0,
    push,
    published: publish.data?.github === true ? publish.data : null,
  };
};
