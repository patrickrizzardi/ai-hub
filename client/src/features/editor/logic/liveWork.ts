import type {
  ChangedFile,
  Collision,
  LiveWorkSnapshot,
  PresenceEntry,
  WorktreeLive,
} from '@shared/validation/LiveWork';
import { PRESENCE_HOLD_MS, WRITE_METER_BUCKETS } from '@shared/validation/LiveWork';

/*
 * How the Editor reads the hub's live work feed (shared/validation/LiveWork.ts): the pushes that
 * patch the last snapshot, how long a presence marker shows, and the figures a channel strip draws.
 * Pure, so the rules that decide what the owner sees are tested without a socket.
 */

/** The row the hub pushed for a worktree, in place of the one held; a worktree not held yet is added. */
export const swapWorktreeLive = (
  snapshot: LiveWorkSnapshot,
  row: WorktreeLive,
): LiveWorkSnapshot => ({
  ...snapshot,
  worktrees: snapshot.worktrees.some((held) => held.worktreeId === row.worktreeId)
    ? snapshot.worktrees.map((held) => (held.worktreeId === row.worktreeId ? row : held))
    : [...snapshot.worktrees, row],
});

/** The project's whole collision list, as the hub pushed it. */
export const swapCollisions = (
  snapshot: LiveWorkSnapshot,
  collisions: ReadonlyArray<Collision>,
): LiveWorkSnapshot => ({ ...snapshot, collisions: [...collisions] });

/**
 * A presence entry in place of the held one for the same worktree, path and kind, so the snapshot
 * keeps the latest per key as the hub's own does; an entry older than the held one is dropped.
 */
export const addPresence = (snapshot: LiveWorkSnapshot, entry: PresenceEntry): LiveWorkSnapshot => {
  const same = (held: PresenceEntry): boolean =>
    held.worktreeId === entry.worktreeId && held.path === entry.path && held.kind === entry.kind;
  const held = snapshot.presence.find(same);
  if (held !== undefined && Date.parse(held.at) > Date.parse(entry.at)) {
    return snapshot;
  }
  return {
    ...snapshot,
    presence:
      held === undefined
        ? [...snapshot.presence, entry]
        : snapshot.presence.map((item) => (same(item) ? entry : item)),
  };
};

/** The entries still inside their hold at `now`: editing 15 s after `at`, reading 8 s. */
export const activePresence = (
  entries: ReadonlyArray<PresenceEntry>,
  now: number,
): Array<PresenceEntry> =>
  entries.filter((entry) => now - Date.parse(entry.at) < PRESENCE_HOLD_MS[entry.kind]);

/**
 * What a worktree's agent is doing to a file right now: its newest editing entry, else its newest
 * reading one; undefined when nothing is inside its hold.
 */
export const presenceNow = (
  entries: ReadonlyArray<PresenceEntry>,
  worktreeId: number,
  now: number,
): PresenceEntry | undefined => {
  const mine = activePresence(entries, now).filter((entry) => entry.worktreeId === worktreeId);
  const newest = (kind: PresenceEntry['kind']): PresenceEntry | undefined =>
    mine
      .filter((entry) => entry.kind === kind)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return newest('editing') ?? newest('reading');
};

/**
 * The last file a worktree's agent was seen in, whatever its age: what a strip names while the
 * feed is paused, when nothing says whether the agent is still there.
 */
export const lastPresence = (
  entries: ReadonlyArray<PresenceEntry>,
  worktreeId: number,
): PresenceEntry | undefined =>
  entries
    .filter((entry) => entry.worktreeId === worktreeId)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];

export interface LineCounts {
  readonly additions: number;
  readonly deletions: number;
}

/** The +/− a strip shows: every changed file's additions and deletions summed. */
export const lineCounts = (files: ReadonlyArray<ChangedFile>): LineCounts => ({
  additions: files.reduce((sum, file) => sum + file.additions, 0),
  deletions: files.reduce((sum, file) => sum + file.deletions, 0),
});

export interface CollisionTally {
  /** Files this worktree shares with at least one other. */
  readonly files: number;
  /** Of those, the files where two worktrees touch the same base lines. */
  readonly sameLines: number;
}

/** How many of a worktree's files collide with another worktree's, and how many on the same lines. */
export const collisionTally = (
  collisions: ReadonlyArray<Collision>,
  worktreeId: number,
): CollisionTally => {
  const mine = collisions.filter((collision) => collision.worktreeIds.includes(worktreeId));
  return {
    files: mine.length,
    sameLines: mine.filter((collision) => collision.overlap === 'sameLines').length,
  };
};

/** The tallest a meter bar draws, in pixels, for a minute with this many file writes or more. */
export const METER_MAX_BAR_PX = 18;
const METER_FLOOR_PX = 2;
const METER_PX_PER_WRITE = 2;

/**
 * The height in pixels of each of the ten meter bars, oldest first: a 2px tick for a minute with
 * no writes, then 2px more per file written, up to 18px. A series of any other length is refused
 * by the contract; it is padded or cut to ten here so a bad row cannot break the strip.
 */
export const meterHeights = (writesPerMinute: ReadonlyArray<number>): Array<number> =>
  Array.from({ length: WRITE_METER_BUCKETS }, (_, index) => {
    const writes = writesPerMinute[writesPerMinute.length - WRITE_METER_BUCKETS + index] ?? 0;
    return Math.min(METER_MAX_BAR_PX, METER_FLOOR_PX + Math.max(0, writes) * METER_PX_PER_WRITE);
  });

/** Whether any minute in the series holds a write. */
export const hasWrites = (writesPerMinute: ReadonlyArray<number>): boolean =>
  writesPerMinute.some((writes) => writes > 0);

/** Whether no worktree of the project has a changed file: the Empty state. */
export const noChanges = (snapshot: LiveWorkSnapshot): boolean =>
  snapshot.worktrees.every((worktree) => worktree.files.length === 0);

/**
 * The newest file an agent was seen editing in a worktree, whatever its age, with how many whole
 * seconds ago that was at `now`; null when it was never seen editing (reading is not a write).
 */
export const lastWrite = (
  entries: ReadonlyArray<PresenceEntry>,
  worktreeId: number,
  now: number,
): { readonly secondsAgo: number; readonly path: string } | null => {
  const newest = entries
    .filter((entry) => entry.worktreeId === worktreeId && entry.kind === 'editing')
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return newest === undefined
    ? null
    : {
        secondsAgo: Math.max(0, Math.floor((now - Date.parse(newest.at)) / 1_000)),
        path: newest.path,
      };
};
