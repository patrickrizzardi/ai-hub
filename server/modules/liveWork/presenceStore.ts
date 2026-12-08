import { PRESENCE_HOLD_MS } from '../../../shared/validation/LiveWork';
import type { PresenceEntry } from '../../../shared/validation/LiveWork';

/*
 * Who is reading or editing which file, as the latest tool call per worktree, path and kind
 * (LiveWork.ts). Process memory: presence lives seconds, so a restart loses nothing worth keeping.
 * An entry is dropped once it is past its hold, which the client applies to its own copy too
 * (PRESENCE_HOLD_MS), so the store never holds more than a worktree's last 15 s of calls.
 */

const byWorktree = new Map<number, Map<string, PresenceEntry>>();

const keyOf = ({ kind, path }: Pick<PresenceEntry, 'kind' | 'path'>): string => `${kind}\0${path}`;

const isHeld = (entry: PresenceEntry, now: number): boolean =>
  now - Date.parse(entry.at) < PRESENCE_HOLD_MS[entry.kind];

// Takes the call in, and drops this worktree's entries that are past their hold.
export const recordPresence = (entry: PresenceEntry, now: number): void => {
  const entries = byWorktree.get(entry.worktreeId) ?? new Map<string, PresenceEntry>();
  byWorktree.set(entry.worktreeId, entries);
  for (const [key, held] of entries) if (!isHeld(held, now)) entries.delete(key);
  entries.set(keyOf(entry), entry);
};

// The entries still within their hold for the worktrees named, oldest first; drops the rest.
export const heldPresence = (
  worktreeIds: ReadonlyArray<number>,
  now: number,
): Array<PresenceEntry> => {
  const held: Array<PresenceEntry> = [];
  for (const worktreeId of worktreeIds) {
    const entries = byWorktree.get(worktreeId);
    if (entries === undefined) continue;
    for (const [key, entry] of entries) {
      if (isHeld(entry, now)) held.push(entry);
      else entries.delete(key);
    }
    if (entries.size === 0) byWorktree.delete(worktreeId);
  }
  return held.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
};

// For tests: forget everything.
export const clearPresence = (): void => {
  byWorktree.clear();
};
