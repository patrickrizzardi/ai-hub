import { useState } from 'react';

import { describeFailure } from '@/lib/failure';

import { lossOf, useRemoveWorktree } from './api/queries';
import type { CreateOwn } from './components/YourWorktrees';
import type { WorktreeRow } from './logic/worktrees';
import type { EditorRestarts } from './useEditorRestarts';

/** A removal the hub refused because the worktree holds work kept nowhere else, awaiting the owner's word. */
export interface PendingRemoval {
  readonly row: WorktreeRow;
  readonly loss: { readonly token: string; readonly lost: string };
}

export interface WorktreeActions {
  /** Makes a worktree of yours from `base` (null: the default branch), picks it and adds it to VS Code. */
  readonly make: (base: string | null) => void;
  /** Removes one of yours at once, or sets `pending` when the hub says it would lose work. */
  readonly remove: (row: WorktreeRow) => void;
  readonly pending: PendingRemoval | null;
  readonly dismissPending: () => void;
  /** Why a removal failed for a reason other than lost work; null when none did. */
  readonly failure: string | null;
  readonly dismissFailure: () => void;
}

/**
 * Making and removing the owner's worktrees from Your worktrees. A new worktree is picked and, while
 * the editor runs, added to VS Code by an attach restart (the editor started before it existed).
 */
export const useWorktreeActions = ({
  create,
  restarts,
  editorRunning,
  onPick,
  onMade,
}: {
  readonly create: CreateOwn;
  readonly restarts: EditorRestarts;
  readonly editorRunning: boolean;
  readonly onPick: (worktreeId: number) => void;
  /** Called once a new worktree is made, to close the popover that asked for it. */
  readonly onMade: () => void;
}): WorktreeActions => {
  const removal = useRemoveWorktree();
  const [pending, setPending] = useState<PendingRemoval | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  return {
    make: (base) => {
      create.mutate(base, {
        onSuccess: (row) => {
          onPick(row.id);
          onMade();
          if (editorRunning) {
            restarts.begin('attach', row.id);
          }
        },
      });
    },
    remove: (row) => {
      setFailure(null);
      removal.mutate(
        { worktreeId: row.worktree.id, lossToken: null },
        {
          onError: (error) => {
            const loss = lossOf(error);
            if (loss === null) {
              setFailure(`Your worktree was not removed: ${describeFailure(error).message}`);
            } else {
              setPending({ row, loss });
            }
          },
        },
      );
    },
    pending,
    dismissPending: () => setPending(null),
    failure,
    dismissFailure: () => setFailure(null),
  };
};
