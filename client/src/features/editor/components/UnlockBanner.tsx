import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { useNow } from '@/lib/clock';
import type { EditorRoot } from '@shared/validation/Editor';
import type { PresenceEntry } from '@shared/validation/LiveWork';

import type { LiveWorkFeed } from '../api/liveWork';
import type { Lane } from '../logic/lanes';
import { lastWrite, presenceNow } from '../logic/liveWork';
import type { WorktreeRow } from '../logic/worktrees';
import { RestartConfirm } from './RestartConfirm';

/**
 * The amber band over VS Code while the owner has an agent's worktree unlocked (ui-standards
 * "Editor"): who it is, what the agent is editing now when the live feed says so, the branch saves
 * land on, and "Lock <agent> again…", which asks first. One per unlocked worktree.
 */
export const UnlockBanner = ({
  row,
  lane,
  presence,
  paused,
  onLock,
}: {
  readonly row: WorktreeRow;
  readonly lane: Lane;
  /** The live feed's presence, which names the file the agent is editing; empty while it is paused. */
  readonly presence: ReadonlyArray<PresenceEntry>;
  /** The live feed has dropped, so nothing says what the agent is doing now. */
  readonly paused: boolean;
  readonly onLock: () => void;
}): ReactElement => {
  const [asking, setAsking] = useState(false);
  const now = useNow();
  const name = row.who ?? 'This agent';
  const editing = paused ? undefined : presenceNow(presence, row.worktree.id, now);
  const write = lastWrite(presence, row.worktree.id, now);
  return (
    <div
      role="note"
      className="flex flex-none items-center gap-2.5 border-b border-warn-edge bg-warn-wash px-3.5 py-2 text-ui leading-[1.4] max-[760px]:flex-wrap"
    >
      <span aria-hidden="true" className="font-bold text-warn">
        ⚠
      </span>
      <span className="min-w-0 flex-1">
        <b className="font-semibold text-fg">You unlocked {lane.monogram}.</b>{' '}
        {editing?.kind === 'editing' ? (
          <>
            {name} is editing{' '}
            <code className="font-mono text-label">{editing.path.split('/').at(-1)}</code> now (
            {write?.secondsAgo ?? 0} s ago); saves
          </>
        ) : (
          'Saves'
        )}{' '}
        land on <code className="font-mono text-label">{row.worktree.branch}</code>.
      </span>
      <RestartConfirm
        kind="lock"
        row={row}
        lastWrite={null}
        open={asking}
        onOpenChange={setAsking}
        onConfirm={onLock}
      >
        <Button
          variant="secondary"
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={asking}
          onClick={() => setAsking(true)}
          className="flex-none gap-1.5"
        >
          <Icon name="lock" size={13} />
          Lock {lane.monogram} again…
        </Button>
      </RestartConfirm>
    </div>
  );
};

/** One banner per agent worktree the owner has unlocked (attached and read-write in VS Code). O(n) in the worktrees. */
export const UnlockBanners = ({
  rows,
  lanes,
  roots,
  feed,
  onLock,
}: {
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly lanes: ReadonlyMap<number, Lane>;
  readonly roots: ReadonlyMap<number, EditorRoot>;
  readonly feed: LiveWorkFeed;
  readonly onLock: (worktreeId: number) => void;
}): ReactElement => (
  <>
    {rows.map((row) => {
      const root = roots.get(row.worktree.id);
      const lane = lanes.get(row.worktree.id);
      return row.mine ||
        root?.attached !== true ||
        root.access !== 'rw' ||
        lane === undefined ? null : (
        <UnlockBanner
          key={row.worktree.id}
          row={row}
          lane={lane}
          presence={feed.data?.presence ?? []}
          paused={feed.status !== 'live'}
          onLock={() => onLock(row.worktree.id)}
        />
      );
    })}
  </>
);
