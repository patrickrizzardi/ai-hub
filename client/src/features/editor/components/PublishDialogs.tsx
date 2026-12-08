import type { ReactElement, RefObject } from 'react';

import { FocusReturnContext } from '@/components/ui/Dialog';
import type { WorktreeChangesView, WorktreePublishView } from '@shared/validation/Worktree';

import type { WorktreeRow } from '../logic/worktrees';
import { ClosePrompt, CommitDialog } from './EditorDialogs';
import { OpenPullDialog } from './PublishControls';

/** What the header's buttons are asking about: closing the editor, committing, or opening a pull request. */
export type Asking = null | 'close' | 'commit' | 'commitThenClose' | 'openPr';

/**
 * The dialog the header's Commit…, Open PR… or Close editor asks for, on the picked worktree. Close
 * with uncommitted files asks what to do first; committing there then closes.
 */
export const PublishDialogs = ({
  asking,
  onAsking,
  target,
  changes,
  published,
  gitLanding,
  onLeave,
}: {
  readonly asking: Asking;
  readonly onAsking: (next: Asking) => void;
  readonly target: WorktreeRow | null;
  readonly changes: WorktreeChangesView | undefined;
  /** The target's branch against GitHub; null with no GitHub remote. */
  readonly published: WorktreePublishView | null;
  readonly gitLanding: RefObject<HTMLSpanElement | null>;
  /** Leaves the Editor, stopping VS Code or keeping it. */
  readonly onLeave: (stopIt: boolean) => void;
}): ReactElement => (
  <>
    {asking === 'close' && target !== null && changes !== undefined ? (
      <ClosePrompt
        row={target}
        changes={changes}
        onStay={() => onAsking(null)}
        onCommit={() => onAsking('commitThenClose')}
        onKeep={() => onLeave(false)}
        onDiscarded={() => onLeave(true)}
      />
    ) : null}
    {(asking === 'commit' || asking === 'commitThenClose') &&
    target !== null &&
    changes !== undefined ? (
      <CommitDialog
        row={target}
        changes={changes}
        onClose={() => onAsking(asking === 'commitThenClose' ? 'close' : null)}
        onCommitted={() => {
          if (asking === 'commitThenClose') {
            onLeave(true);
          } else {
            onAsking(null);
          }
        }}
      />
    ) : null}
    {asking === 'openPr' && target !== null && published !== null ? (
      <FocusReturnContext.Provider value={gitLanding}>
        <OpenPullDialog row={target} publish={published} onClose={() => onAsking(null)} />
      </FocusReturnContext.Provider>
    ) : null}
  </>
);
