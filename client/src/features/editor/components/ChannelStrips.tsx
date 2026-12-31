import { plural } from '@/lib/words';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import { useNow } from '@/lib/clock';
import { formatClockTime } from '@/lib/duration';
import type { EditorRoot } from '@shared/validation/Editor';
import type { LiveWorkSnapshot, WorktreeLive } from '@shared/validation/LiveWork';

import type { LiveWorkFeed } from '../api/liveWork';
import { secondsSince } from '../logic/clock';
import type { Lane } from '../logic/lanes';
import {
  collisionTally,
  lastPresence,
  lastWrite,
  lineCounts,
  noChanges,
  presenceNow,
} from '../logic/liveWork';
import type { Restart } from '../logic/restart';
import { busyKind } from '../logic/restart';
import type { WorktreeRow } from '../logic/worktrees';
import { AttachCard } from './AttachCard';
import { LaneBadge, laneClasses } from './LaneBadge';
import { PresenceChip } from './PresenceChip';
import { RestartConfirm } from './RestartConfirm';
import { StripStatus } from './StripStatus';
import { BusyWords, StripControl, stripAccess } from './StripControl';
import type { MeterMode } from './WriteMeter';
import { WriteMeter } from './WriteMeter';

/*
 * The mixing desk's channel strips (ui-standards "Editor"): one per worktree across the top of the
 * Editor, yours first. At 2560 a strip is 104px tall and adds the branch, the +/− counts, what
 * the agent is doing now, a state chip and one labelled button; at 1080 it is one 40px row with one
 * 24×24 control. The control unlocks, locks or attaches (each restarts VS Code, so each asks first)
 * or, on yours, opens Your worktrees. VS Code is one editor for every worktree, so a strip opens
 * nothing of its own.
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
          as of {formatClockTime(feed.lastUpdateAt)}
        </span>
      ) : null}
    </span>
  );
};

/** ⚠ and how many of this worktree's files another worktree changed too, on the same lines or not. */
const CollisionFlag = ({
  files,
  sameLines,
  className,
}: {
  readonly files: number;
  readonly sameLines: number;
  readonly className?: string;
}): ReactElement | null =>
  files === 0 ? null : (
    <Tooltip
      content={`${plural(files, 'file')} also changed in another worktree${sameLines === 0 ? ', on different lines' : `, ${sameLines} on the same lines`}`}
    >
      <span
        tabIndex={0}
        className={cx(
          'inline-flex flex-none items-center gap-1 rounded-chip bg-warn-soft px-1.5 py-[3px] text-micro leading-none font-medium text-warn',
          className,
        )}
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
  onOpenFile,
}: {
  readonly row: WorktreeRow;
  readonly live: WorktreeLive | undefined;
  readonly feed: LiveWorkFeed;
  /** An unattached worktree's file is a link that opens its Attach card; absent for attached ones. */
  readonly onOpenFile?: (() => void) | undefined;
}): ReactElement => {
  const now = useNow();
  const frozen = feed.status === 'paused';
  if (frozen && feed.data !== null) {
    // no ✎ / ◎ chip while the feed is down: it would claim the agent is in the file now
    const seen = lastPresence(feed.data.presence, row.worktree.id);
    if (seen !== undefined) {
      return (
        <span className="block min-w-0 truncate text-small text-dim" title={seen.path}>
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
        {onOpenFile === undefined ? (
          <span className="block min-w-0 truncate text-small text-fg" title={presence.path}>
            {presence.path.split('/').at(-1)}
          </span>
        ) : (
          <button
            type="button"
            title={`${presence.path}: attach this worktree to open it`}
            onClick={(event) => {
              event.stopPropagation();
              onOpenFile();
            }}
            className="min-w-0 cursor-pointer truncate bg-transparent p-0 text-left text-small text-read underline underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
          >
            {presence.path.split('/').at(-1)}
          </button>
        )}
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
  return <span className="block min-w-0 truncate text-meta text-faint">{text}</span>;
};

/** Seven or more strips at 1080: agent strips drop the name, since the badge and a tooltip carry it. */
const COMPACT_FROM = 7;

type Popover = 'confirm' | 'attach' | null;

/** The strip's flex weight: 1 at 2560; at 1080 an unattached strip is wide and yours widens when crowded. */
const stripGrow = (
  row: WorktreeRow,
  { unattached, compact, tall }: { unattached: boolean; compact: boolean; tall: boolean },
): number => {
  if (tall) {
    return 1;
  }
  if (unattached) {
    return 2.6;
  }
  return compact && row.mine ? 1.8 : 1;
};

/** The narrowest a strip gets before the row wraps: wide enough that its own lines and controls never touch. */
const stripMinWidth = ({
  unattached,
  compact,
  tall,
}: {
  unattached: boolean;
  compact: boolean;
  tall: boolean;
}): string => {
  if (tall) {
    return 'min-w-[280px]';
  }
  if (unattached) {
    return 'min-w-[330px]';
  }
  return compact ? 'min-w-[172px]' : 'min-w-[180px]';
};

/** ✎ or ◎ and nothing else: the strip's presence mark at 1080, coloured as the chip is. */
const PresenceGlyph = ({ kind }: { readonly kind: 'editing' | 'reading' }): ReactElement => (
  <span
    role="img"
    aria-label={kind === 'editing' ? 'editing now' : 'reading now'}
    className={cx('flex-none', kind === 'editing' ? 'text-ok' : 'text-read')}
  >
    {kind === 'editing' ? '✎' : '◎'}
  </span>
);

interface StripProps {
  readonly row: WorktreeRow;
  readonly lane: Lane;
  readonly root: EditorRoot | undefined;
  readonly feed: LiveWorkFeed;
  readonly restarts: ReadonlyArray<Restart>;
  readonly picked: boolean;
  readonly tall: boolean;
  readonly compact: boolean;
  readonly onRestart: (kind: 'unlock' | 'lock' | 'attach', worktreeId: number) => void;
  readonly onWorktrees: () => void;
}

/** The strip's write meter for the feed's state. */
const StripMeter = ({
  feed,
  lane,
  live,
}: {
  readonly feed: LiveWorkFeed;
  readonly lane: Lane;
  readonly live: WorktreeLive | undefined;
}): ReactElement => (
  <WriteMeter
    mode={meterMode(feed)}
    tone={lane.tone}
    writesPerMinute={live?.writesPerMinute ?? noWrites}
  />
);

interface BodyProps {
  readonly row: WorktreeRow;
  readonly lane: Lane;
  readonly name: string;
  readonly feed: LiveWorkFeed;
  readonly live: WorktreeLive | undefined;
  readonly tally: { readonly files: number; readonly sameLines: number };
  readonly meter: ReactElement | null;
  readonly control: ReactElement;
  /** Set on an unattached strip: its file link opens the Attach card. */
  readonly onOpenFile: (() => void) | undefined;
}

/** The 104px strip of the 2560 layout: badge, name, state, meter, branch, counts and the agent's file. */
const TallBody = ({
  row,
  lane,
  name,
  feed,
  live,
  tally,
  meter,
  control,
  onOpenFile,
}: BodyProps): ReactElement => (
  <>
    <div className="flex items-center gap-2.5">
      <LaneBadge lane={lane} size="lg" />
      <span className="grid min-w-0 flex-1 gap-1">
        <b className="truncate text-ui leading-tight font-semibold text-fg" title={name}>
          {name}
        </b>
        <StripStatus row={row} pulse={feed.status === 'live'} />
      </span>
      {meter}
    </div>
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
      <div className="min-w-0 flex-1 overflow-hidden">
        <NowLine row={row} live={live} feed={feed} onOpenFile={onOpenFile} />
      </div>
      {control}
    </div>
  </>
);

interface CompactBodyProps extends BodyProps {
  readonly showName: boolean;
  readonly presenceKind: 'editing' | 'reading' | undefined;
}

/** The one-row strip of the 1080 layout. A narrow strip drops its agent's name: badge and tooltip carry it. */
const CompactBody = ({
  row,
  lane,
  name,
  feed,
  tally,
  meter,
  control,
  showName,
  presenceKind,
}: CompactBodyProps): ReactElement => (
  <>
    <LaneBadge lane={lane} />
    <StripStatus row={row} pulse={feed.status === 'live'} className="*:last:sr-only" />
    <b
      className={cx(
        'min-w-0 truncate text-small leading-tight font-medium text-fg',
        row.mine && 'font-mono',
        !showName && 'sr-only',
      )}
    >
      {row.mine ? row.worktree.branch : name}
    </b>
    <span className="ml-auto flex flex-none items-center gap-1.5">
      {presenceKind === undefined ? null : <PresenceGlyph kind={presenceKind} />}
      <CollisionFlag {...tally} className="@max-[240px]:sr-only" />
      {meter}
      {control}
    </span>
  </>
);

interface StripPopoverProps {
  readonly row: WorktreeRow;
  readonly lane: Lane;
  readonly access: ReturnType<typeof stripAccess>;
  readonly feed: LiveWorkFeed;
  readonly live: WorktreeLive | undefined;
  readonly popover: Popover;
  readonly onPopover: (next: Popover) => void;
  readonly onRestart: StripProps['onRestart'];
  readonly children: ReactElement;
}

/** Wraps a strip in the popover its control opens: the restart confirm, the Attach card, or none. */
const StripPopover = ({
  row,
  lane,
  access,
  feed,
  live,
  popover,
  onPopover,
  onRestart,
  children,
}: StripPopoverProps): ReactElement => {
  const now = useNow();
  if (access === 'locked' || access === 'unlocked') {
    const kind = access === 'locked' ? 'unlock' : 'lock';
    return (
      <RestartConfirm
        kind={kind}
        row={row}
        lastWrite={feed.data === null ? null : lastWrite(feed.data.presence, row.worktree.id, now)}
        open={popover === 'confirm'}
        onOpenChange={(open) => onPopover(open ? 'confirm' : null)}
        onConfirm={() => onRestart(kind, row.worktree.id)}
      >
        {children}
      </RestartConfirm>
    );
  }
  if (access === 'unattached') {
    return (
      <AttachCard
        row={row}
        lane={lane}
        live={live}
        presence={feed.data?.presence ?? []}
        open={popover === 'attach'}
        onOpenChange={(open) => onPopover(open ? 'attach' : null)}
        onAttach={() => onRestart('attach', row.worktree.id)}
      >
        {children}
      </AttachCard>
    );
  }
  return children;
};

const hatch =
  'bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgb(255_255_255/0.035)_6px_7px)]';

const stripName = (row: WorktreeRow): string => (row.mine ? 'You' : (row.who ?? 'Agent'));

/** ✎ or ◎ for the strip while the feed is live; none while it is paused, since it would claim a stale file. */
const livePresenceKind = (
  feed: LiveWorkFeed,
  worktreeId: number,
  now: number,
): 'editing' | 'reading' | undefined =>
  feed.data === null || feed.status === 'paused'
    ? undefined
    : presenceNow(feed.data.presence, worktreeId, now)?.kind;

/** One worktree's strip with its control and the popover the control opens. */
const Strip = ({
  row,
  lane,
  root,
  feed,
  restarts,
  picked,
  tall,
  compact,
  onRestart,
  onWorktrees,
}: StripProps): ReactElement => {
  const [popover, setPopover] = useState<Popover>(null);
  const now = useNow();
  const live = liveRowOf(feed.data, row.worktree.id);
  const access = stripAccess(row, root);
  const unattached = access === 'unattached';
  const busy = busyKind(restarts, row.worktree.id, root?.attached ?? true);
  const name = stripName(row);
  const presenceKind = livePresenceKind(feed, row.worktree.id, now);
  const press = (): void => {
    if (access === 'yours') {
      onWorktrees();
    } else {
      setPopover(unattached ? 'attach' : 'confirm');
    }
  };
  const openAttach: (() => void) | undefined =
    unattached && busy === null ? () => setPopover('attach') : undefined;
  const bodyProps: BodyProps = {
    row,
    lane,
    name,
    feed,
    live,
    tally: collisionTally(feed.data?.collisions ?? [], row.worktree.id),
    meter: busy === null ? <StripMeter feed={feed} lane={lane} live={live} /> : null,
    control:
      busy === null ? (
        <StripControl
          row={row}
          access={access}
          tall={tall}
          expanded={popover !== null}
          onPress={press}
        />
      ) : (
        <BusyWords kind={busy} />
      ),
    onOpenFile: openAttach,
  };
  return (
    <StripPopover
      row={row}
      lane={lane}
      access={access}
      feed={feed}
      live={live}
      popover={popover}
      onPopover={setPopover}
      onRestart={onRestart}
    >
      <li
        aria-label={`${name}, ${lane.monogram}`}
        title={tall ? undefined : `${name} · ${row.worktree.branch}`}
        // a click anywhere on an unattached strip opens its Attach card (the button is the keyboard's way in)
        onClick={openAttach}
        style={{ flexGrow: stripGrow(row, { unattached, compact, tall }) }}
        className={cx(
          '@container flex-[1_1_0%] border-t-[3px] border-l border-l-line-solid first:border-l-0',
          laneClasses[lane.tone].top,
          picked && 'bg-hover',
          (unattached || busy === 'attach') && hatch,
          stripMinWidth({ unattached, compact, tall }),
          tall
            ? 'grid h-[104px] content-between gap-1.5 px-3 pt-2.5 pb-2.5'
            : 'flex h-10 items-center gap-2 pr-2 pl-2.5',
        )}
      >
        {tall ? (
          <TallBody {...bodyProps} />
        ) : (
          <CompactBody
            {...bodyProps}
            showName={!compact || row.mine || unattached}
            presenceKind={presenceKind}
          />
        )}
      </li>
    </StripPopover>
  );
};

interface ChannelStripsProps {
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly lanes: ReadonlyMap<number, Lane>;
  readonly feed: LiveWorkFeed;
  /** The editor's roots by worktree id: what each is to VS Code. Empty until the editor has said. */
  readonly roots: ReadonlyMap<number, EditorRoot>;
  /** The owner's restarts still waiting for VS Code, whose strips show busy. */
  readonly restarts: ReadonlyArray<Restart>;
  /** The worktree of yours that Commit… and Push act on. */
  readonly targetId: number | null;
  /** 104px strips with the branch, counts and what the agent is doing, else 40px rows. */
  readonly tall: boolean;
  readonly onRestart: (kind: 'unlock' | 'lock' | 'attach', worktreeId: number) => void;
  /** Opens Your worktrees. */
  readonly onWorktrees: () => void;
}

/**
 * The channel strips, one per worktree, yours first. They wrap onto more rows rather than scroll
 * sideways (a strip never gets narrower than its design needs), and the block grows to three rows at
 * most (3 × 104px tall strips + the 1px rule = 313px; 3 × 40px rows + 1px = 121px) and scrolls
 * vertically inside itself past that, so the dock and VS Code keep the rest of the height.
 * O(n) per render in the worktrees.
 */
export const ChannelStrips = ({
  rows,
  lanes,
  feed,
  roots,
  restarts,
  targetId,
  tall,
  onRestart,
  onWorktrees,
}: ChannelStripsProps): ReactElement => (
  <ul
    aria-label="Worktrees"
    // the Editor's rail tab keeps clear below the strips: it looks for this attribute
    data-rail-limit=""
    className={cx(
      'm-0 flex flex-none list-none flex-wrap content-start overflow-x-hidden overflow-y-auto overscroll-contain border-b border-line-solid bg-rail p-0',
      tall ? 'max-h-[313px]' : 'max-h-[121px]',
    )}
  >
    {rows.map((row) => {
      const lane = lanes.get(row.worktree.id);
      return lane === undefined ? null : (
        <Strip
          key={row.worktree.id}
          row={row}
          lane={lane}
          root={roots.get(row.worktree.id)}
          feed={feed}
          restarts={restarts}
          picked={row.worktree.id === targetId}
          tall={tall}
          compact={rows.length >= COMPACT_FROM}
          onRestart={onRestart}
          onWorktrees={onWorktrees}
        />
      );
    })}
  </ul>
);
