import type { ReactElement, RefObject } from 'react';

import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import type { WorktreePublishView } from '@shared/validation/Worktree';

import type { Lane } from '../logic/lanes';
import type { WorktreeRow } from '../logic/worktrees';
import { GitGroup } from './PublishControls';
import type { PushBranch } from './PublishControls';
import { LaneBadge } from './LaneBadge';
import type { CreateOwn } from './YourWorktrees';
import { YourWorktrees } from './YourWorktrees';

/** What the Editor's one-row header holds at its end: where Commit… acts, its status, Commit…, git and Close editor. */
export const HeaderActions = ({
  own,
  target,
  targetLane,
  uncommitted,
  publish,
  push,
  gitLanding,
  create,
  defaultBranch,
  worktreesOpen,
  onWorktreesOpenChange,
  onPick,
  onCreate,
  onRemove,
  onCommit,
  onOpenPr,
  onClose,
}: {
  readonly own: ReadonlyArray<WorktreeRow>;
  readonly target: WorktreeRow | null;
  readonly targetLane: Lane | undefined;
  readonly uncommitted: number;
  /** The target's branch against GitHub; null for a project with no GitHub repository. */
  readonly publish: WorktreePublishView | null;
  readonly push: PushBranch;
  readonly gitLanding: RefObject<HTMLSpanElement | null>;
  readonly create: CreateOwn;
  readonly defaultBranch: string | null;
  readonly worktreesOpen: boolean;
  readonly onWorktreesOpenChange: (open: boolean) => void;
  readonly onPick: (worktreeId: number) => void;
  readonly onCreate: (base: string | null) => void;
  readonly onRemove: (row: WorktreeRow) => void;
  readonly onCommit: () => void;
  readonly onOpenPr: () => void;
  readonly onClose: () => void;
}): ReactElement => {
  const commit = (
    <Button
      variant="secondary"
      size="sm"
      disabled={target === null || uncommitted === 0}
      onClick={onCommit}
    >
      Commit…
    </Button>
  );
  return (
    <>
      <span aria-hidden="true" className="h-5 w-px flex-none bg-line-strong" />
      <span className="flex-none text-small text-dim">Commit to</span>
      <YourWorktrees
        own={own}
        pickedId={target?.worktree.id ?? null}
        defaultBranch={defaultBranch}
        create={create}
        open={worktreesOpen}
        onOpenChange={onWorktreesOpenChange}
        onPick={onPick}
        onCreate={onCreate}
        onRemove={onRemove}
      >
        <Button
          variant="secondary"
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={worktreesOpen}
          aria-label={
            target === null
              ? 'Commit to: none of your worktrees'
              : `Commit to ${target.worktree.branch}`
          }
          onClick={() => onWorktreesOpenChange(!worktreesOpen)}
          className="max-w-[260px] min-w-0 gap-2"
        >
          {targetLane === undefined ? null : <LaneBadge lane={targetLane} />}
          <span className="min-w-0 truncate font-mono">
            {target?.worktree.branch ?? 'no worktree'}
          </span>
          <span aria-hidden="true" className="text-dim">
            ▾
          </span>
        </Button>
      </YourWorktrees>
      {target === null ? null : (
        <GitGroup
          publish={publish}
          uncommitted={uncommitted}
          push={push}
          landing={gitLanding}
          commit={
            uncommitted === 0 ? (
              commit
            ) : (
              <Tooltip content="Commits these files through the hub. The editor itself cannot write to git.">
                {commit}
              </Tooltip>
            )
          }
          onOpenPr={onOpenPr}
        />
      )}
      <Tooltip
        content={
          uncommitted === 0
            ? 'Close the editor and go back to the project overview'
            : 'Asks what to do with the uncommitted files before it closes'
        }
      >
        <Button variant="ghost" size="sm" onClick={onClose}>
          Close editor
        </Button>
      </Tooltip>
    </>
  );
};
