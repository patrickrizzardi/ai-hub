import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { useNow } from '@/lib/clock';
import { formatClockTime } from '@/lib/duration';
import type { LiveWorkSnapshot } from '@shared/validation/LiveWork';

import type { LiveWorkFeed } from '../api/liveWork';
import { secondsSince } from '../logic/clock';
import type { Lane } from '../logic/lanes';
import { presenceNow } from '../logic/liveWork';
import type { WorktreeRow } from '../logic/worktrees';
import { LaneBadge } from './LaneBadge';
import { PresenceChip } from './PresenceChip';

/*
 * The two lines the Editor shows under the strips when the live feed has something to say
 * (ui-standards "Editor"): nothing has changed yet, or the feed dropped. Each goes away with no
 * motion and no toast when the data it describes arrives.
 */

/** One running agent: its badge, and the file it has open or "working · nothing written yet". */
const RunningAgent = ({
  row,
  lane,
  data,
}: {
  readonly row: WorktreeRow;
  readonly lane: Lane;
  readonly data: LiveWorkSnapshot;
}): ReactElement => {
  const now = useNow();
  const presence = presenceNow(data.presence, row.worktree.id, now);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <LaneBadge lane={lane} />
      {presence === undefined ? (
        <span className="flex items-center gap-1.5 text-small text-dim">
          <span aria-hidden="true" className="size-1.5 rounded-round bg-ok" />
          working · nothing written yet
        </span>
      ) : (
        <>
          <PresenceChip kind={presence.kind} secondsAgo={secondsSince(presence.at, now)} />
          <span className="truncate text-small text-fg" title={presence.path}>
            {presence.path.split('/').at(-1)}
          </span>
        </>
      )}
    </span>
  );
};

/**
 * No worktree has a changed file. Says so, names every agent running now and what it has open,
 * and offers the one next step, Open Sessions.
 */
export const EmptyLine = ({
  rows,
  lanes,
  data,
  onOpenSessions,
}: {
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly lanes: ReadonlyMap<number, Lane>;
  readonly data: LiveWorkSnapshot;
  readonly onOpenSessions: () => void;
}): ReactElement => {
  const running = rows.filter((row) => row.running);
  return (
    <div
      role="status"
      className="flex flex-none items-center gap-3 border-b border-line-solid bg-panel px-3.5 py-2.5"
    >
      <Icon name="info" size={16} className="flex-none text-dim" />
      <div className="grid min-w-0 flex-1 gap-1.5">
        <p className="m-0 text-ui leading-normal text-dim">
          <b className="font-semibold text-fg">No changes in any worktree yet.</b> Changed files
          show on the strips and in Source Control as soon as an agent writes one.
        </p>
        {running.length === 0 ? null : (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span className="text-small text-dim">Running now</span>
            {running.map((row) => {
              const lane = lanes.get(row.worktree.id);
              return lane === undefined ? null : (
                <RunningAgent key={row.worktree.id} row={row} lane={lane} data={data} />
              );
            })}
          </div>
        )}
      </div>
      <Button variant="secondary" onClick={onOpenSessions}>
        Open Sessions
      </Button>
    </div>
  );
};

/**
 * The feed dropped: what is frozen, what still works, when it last updated and when it next tries.
 * Reconnect now tries at once.
 */
export const PausedLine = ({ feed }: { readonly feed: LiveWorkFeed }): ReactElement => {
  const now = useNow();
  const last = feed.lastUpdateAt === null ? 'none yet' : formatClockTime(feed.lastUpdateAt, true);
  const next =
    feed.retry === null
      ? ''
      : ` · try ${feed.retry.attempt}, next in ${Math.max(0, Math.ceil((feed.retry.at - now) / 1_000))} s`;
  return (
    <div
      role="status"
      className="flex flex-none items-start gap-3 border-b border-warn-edge bg-warn-wash px-3.5 py-2.5"
    >
      <span aria-hidden="true" className="flex-none text-ui leading-normal text-warn">
        ⚠
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5 text-small leading-normal text-dim">
        <p className="m-0">
          <b className="text-ui font-semibold text-fg">Live changes paused · reconnecting.</b> Last
          update {last}
          {next}
        </p>
        <p className="m-0">
          Frozen: write meters, +/− counts, ⚠ same-file flags, the Editor tab count. No ✎ / ◎
          presence until it reconnects. Still working: VS Code, saving, Source Control (read from
          disk), chat.
        </p>
      </div>
      <Button variant="secondary" onClick={feed.reconnect}>
        Reconnect now
      </Button>
    </div>
  );
};
