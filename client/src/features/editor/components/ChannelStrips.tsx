import type { ReactElement, ReactNode } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import { useNow } from '@/lib/clock';
import type { LiveWorkSnapshot, WorktreeLive } from '@shared/validation/LiveWork';

import type { LiveWorkFeed } from '../api/liveWork';
import { clockTime, secondsSince } from '../logic/clock';
import type { Lane } from '../logic/lanes';
import {
  collisionTally,
  lastPresence,
  lineCounts,
  noChanges,
  presenceNow,
} from '../logic/liveWork';
import type { WorktreeRow } from '../logic/worktrees';
import { plural } from '../logic/worktrees';
import { LaneBadge, laneClasses } from './LaneBadge';
import { PresenceChip } from './PresenceChip';
import { StripStatus } from './StripStatus';
import type { MeterMode } from './WriteMeter';
import { WriteMeter } from './WriteMeter';

/*
 * The mixing desk's channel strips (ui-standards "Editor"): one per worktree across the top of the
 * Editor, yours first. At 2560 a strip is 104px tall and adds the branch, the +/− counts and what
 * the agent is doing now; at 1080 it is one 40px row. Pressing a strip opens that worktree's VS Code.
 */

const noWrites: ReadonlyArray<number> = Array.from({ length: 10 }, () => 0);

const meterMode = (feed: LiveWorkFeed): MeterMode => {
  if (feed.data === null || feed.status === 'loading') {
    return 'skeleton';
  }
  if (feed.status === 'paused') {
    return 'frozen';
  }
  return noChanges(feed.data) ? 'flat' : 'live';
};

const liveRowOf = (data: LiveWorkSnapshot | null, worktreeId: number): WorktreeLive | undefined =>
  data?.worktrees.find((row) => row.worktreeId === worktreeId);

/** The +/− counts: green plus, red minus; dimmed and dated while the feed is paused. */
const Counts = ({
  live,
  feed,
}: {
  readonly live: WorktreeLive | undefined;
  readonly feed: LiveWorkFeed;
}): ReactElement | null => {
  if (feed.status === 'loading' || feed.data === null) {
    return <span aria-hidden="true" className="h-3 w-[58px] flex-none bg-surface-3" />;
  }
  const { additions, deletions } = lineCounts(live?.files ?? []);
  const frozen = feed.status === 'paused';
  return (
    <span
      className={cx(
        'inline-flex flex-none items-baseline gap-1.5 font-mono text-small font-medium tabular-nums',
        frozen && 'opacity-60',
      )}
    >
      <span className="text-ok">+{additions}</span>
      <span className="text-crit">−{deletions}</span>
      {frozen && feed.lastUpdateAt !== null ? (
        <span className="font-sans text-micro font-normal text-dim opacity-100">
          as of {clockTime(feed.lastUpdateAt, false)}
        </span>
      ) : null}
    </span>
  );
};

/** ⚠ and how many of this worktree's files another worktree changed too, on the same lines or not. */
const CollisionFlag = ({
  files,
  sameLines,
}: {
  readonly files: number;
  readonly sameLines: number;
}): ReactElement | null =>
  files === 0 ? null : (
    <Tooltip
      content={`${plural(files, 'file')} also changed in another worktree${sameLines === 0 ? ', on different lines' : `, ${sameLines} on the same lines`}`}
    >
      <span
        tabIndex={0}
        className="inline-flex flex-none items-center gap-1 rounded-chip bg-warn-soft px-1.5 py-[3px] text-micro leading-none font-medium text-warn"
      >
        <span aria-hidden="true">⚠</span>
        <span className="sr-only">Collision: </span>
        {files}
        <span className="sr-only"> {files === 1 ? 'file' : 'files'} also changed elsewhere</span>
      </span>
    </Tooltip>
  );

/** What a worktree's agent is doing now: the file it has open, else how much it changed. */
const NowLine = ({
  row,
  live,
  feed,
}: {
  readonly row: WorktreeRow;
  readonly live: WorktreeLive | undefined;
  readonly feed: LiveWorkFeed;
}): ReactElement => {
  const now = useNow();
  const frozen = feed.status === 'paused';
  if (frozen && feed.data !== null) {
    // no ✎ / ◎ chip while the feed is down: it would claim the agent is in the file now
    const seen = lastPresence(feed.data.presence, row.worktree.id);
    if (seen !== undefined) {
      return (
        <span className="min-w-0 truncate text-small text-dim" title={seen.path}>
          {seen.kind === 'editing' ? 'Editing' : 'Reading'} {seen.path.split('/').at(-1)}
        </span>
      );
    }
  }
  const presence =
    feed.data === null ? undefined : presenceNow(feed.data.presence, row.worktree.id, now);
  if (presence !== undefined) {
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <PresenceChip kind={presence.kind} secondsAgo={secondsSince(presence.at, now)} />
        <span className="min-w-0 truncate text-small text-fg" title={presence.path}>
          {presence.path.split('/').at(-1)}
        </span>
      </span>
    );
  }
  const files = live?.files.length ?? 0;
  let text = 'Nothing written yet';
  if (feed.data === null) {
    text = '';
  } else if (files > 0) {
    text = row.mine
      ? `${plural(files, 'file')} changed`
      : `${plural(files, 'file')} changed so far`;
  }
  return <span className="min-w-0 truncate text-meta text-faint">{text}</span>;
};

/** The strip's identity: badge, name and status, pressed to open this worktree's VS Code. */
const Identity = ({
  row,
  lane,
  open,
  pulse,
  tall,
  onOpen,
}: {
  readonly row: WorktreeRow;
  readonly lane: Lane;
  readonly open: boolean;
  readonly pulse: boolean;
  readonly tall: boolean;
  readonly onOpen: () => void;
}): ReactElement => {
  const name = row.mine ? 'You' : (row.who ?? 'Agent');
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-label={`Open ${lane.monogram} ${name}'s worktree in VS Code`}
      onClick={onOpen}
      className={cx(
        'flex min-w-0 flex-1 items-center gap-2.5 rounded-control text-left',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc',
      )}
    >
      <LaneBadge lane={lane} size={tall ? 'lg' : 'sm'} />
      {tall ? (
        <span className="grid min-w-0 flex-1 gap-1">
          <b className="truncate text-ui leading-tight font-semibold text-fg">{name}</b>
          <StripStatus row={row} pulse={pulse} />
        </span>
      ) : (
        <>
          <StripStatus row={row} pulse={pulse} className="*:last:sr-only" />
          <b className="min-w-0 flex-1 truncate text-small leading-tight font-medium text-fg">
            {name}
          </b>
        </>
      )}
    </button>
  );
};

interface ChannelStripsProps {
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly lanes: ReadonlyMap<number, Lane>;
  readonly feed: LiveWorkFeed;
  /** The worktree whose VS Code is open. */
  readonly openId: number;
  /** 104px strips with the branch, counts and what the agent is doing, else 40px rows. */
  readonly tall: boolean;
  readonly onOpen: (worktreeId: number) => void;
  /**
   * The slot at a strip's end, left clean for the Read-only / Editable control and the worktree
   * actions the design has yet to draw; nothing renders in it today.
   */
  readonly control?: (row: WorktreeRow, lane: Lane) => ReactNode;
}

/** The row of channel strips, one per worktree. O(n) per render in the worktrees. */
export const ChannelStrips = ({
  rows,
  lanes,
  feed,
  openId,
  tall,
  onOpen,
  control,
}: ChannelStripsProps): ReactElement => {
  const mode = meterMode(feed);
  const pulse = feed.status === 'live';
  return (
    <ul
      aria-label="Worktrees"
      className="m-0 flex flex-none list-none overflow-x-auto border-b border-line-solid bg-rail p-0"
    >
      {rows.map((row) => {
        const lane = lanes.get(row.worktree.id);
        if (lane === undefined) {
          return null;
        }
        const live = liveRowOf(feed.data, row.worktree.id);
        const tally = collisionTally(feed.data?.collisions ?? [], row.worktree.id);
        const open = row.worktree.id === openId;
        const meter = (
          <WriteMeter
            mode={mode}
            tone={lane.tone}
            writesPerMinute={live?.writesPerMinute ?? noWrites}
          />
        );
        return (
          <li
            key={row.worktree.id}
            className={cx(
              'min-w-[200px] flex-1 border-t-[3px] border-l border-l-line-solid first:border-l-0',
              laneClasses[lane.tone].top,
              open && 'bg-hover',
              tall
                ? 'grid h-[104px] content-between gap-1.5 px-3 pt-2.5 pb-2.5'
                : 'flex h-10 items-center gap-2.5 px-2.5',
            )}
          >
            <div className={cx('flex items-center gap-2.5', !tall && 'min-w-0 flex-1')}>
              <Identity
                row={row}
                lane={lane}
                open={open}
                pulse={pulse}
                tall={tall}
                onOpen={() => onOpen(row.worktree.id)}
              />
              {tall ? null : <CollisionFlag {...tally} />}
              {meter}
            </div>
            {tall ? (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-meta text-placeholder"
                    title={row.worktree.branch}
                  >
                    {row.worktree.branch}
                  </span>
                  <CollisionFlag {...tally} />
                  <Counts live={live} feed={feed} />
                </div>
                <div className="flex min-w-0 items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <NowLine row={row} live={live} feed={feed} />
                  </div>
                  {control?.(row, lane)}
                </div>
              </>
            ) : (
              control?.(row, lane)
            )}
          </li>
        );
      })}
    </ul>
  );
};
