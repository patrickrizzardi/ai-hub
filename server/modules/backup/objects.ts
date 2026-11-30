// cspell:words Thhmmss
import { randomBytes } from 'node:crypto';

/*
 * The names this feature gives its objects, and which of them retention may delete. Imports nothing
 * of the hub: the restore script uses it too. This file is the one place a backup name is made or
 * read.
 *
 * A new object is `<prefix>/hub-backup-<UTC yyyy-mm-dd-T-hh-mm-ss>Z-<8 hex>.dump.enc` (no leading
 * slash with an empty prefix), such as `hub-backup-2026-11-30-T-17-44-13Z-ab12cd34.dump.enc`: dashes
 * only, no colon, because a file with a colon in its name cannot be saved on Windows. Backups made
 * before that were named `hub-backup-<UTC yyyymmddThhmmssZ>-<8 hex>.dump.enc`, and are still read.
 * The two formats do not sort together as text, so "oldest first" and "latest" go by the time parsed
 * from the name, never by the name.
 *
 * Retention and the restore's list match one of these two shapes directly under the prefix and
 * nothing else, so a file somebody else put in the bucket, or in a folder below the prefix, is
 * never listed as a backup and never deleted.
 */

const NAME_SHAPES: ReadonlyArray<RegExp> = [
  /^hub-backup-(\d{4})-(\d{2})-(\d{2})-T-(\d{2})-(\d{2})-(\d{2})Z-[0-9a-f]{8}\.dump\.enc$/,
  /^hub-backup-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{8}\.dump\.enc$/,
];

const DAY_MS = 24 * 60 * 60 * 1000;

// 2026-11-30T17:44:13.456Z -> 2026-11-30-T-17-44-13Z
const stamp = (when: Date): string =>
  when
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace('T', '-T-')
    .replaceAll(':', '-');

export const listPrefixOf = (keyPrefix: string): string =>
  keyPrefix === '' ? '' : `${keyPrefix}/`;

export const newObjectKey = (keyPrefix: string, startedAt: Date): string =>
  `${listPrefixOf(keyPrefix)}hub-backup-${stamp(startedAt)}-${randomBytes(4).toString('hex')}.dump.enc`;

// When a backup this feature wrote was made, from its name; null for any other key.
export const backupTimeOf = (keyPrefix: string, key: string): Date | null => {
  const listPrefix = listPrefixOf(keyPrefix);
  if (!key.startsWith(listPrefix)) return null;
  const name = key.slice(listPrefix.length);
  let match: RegExpExecArray | null = null;
  for (const shape of NAME_SHAPES) {
    match = shape.exec(name);
    if (match !== null) break;
  }
  if (match === null) return null;
  const [, year, month, day, hour, minute, second] = match;
  const when = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  return Number.isNaN(when.getTime()) ? null : when;
};

// The keys retention deletes: backups this feature wrote under the prefix that are more than
// retentionDays old, and never `keep` (the object this run just made and verified).
export const expiredKeys = (options: {
  keyPrefix: string;
  keys: ReadonlyArray<string>;
  keep: string;
  now: Date;
  retentionDays: number;
}): Array<string> => {
  const cutoff = options.now.getTime() - options.retentionDays * DAY_MS;
  return options.keys.filter((key) => {
    if (key === options.keep) return false;
    const madeAt = backupTimeOf(options.keyPrefix, key);
    return madeAt !== null && madeAt.getTime() < cutoff;
  });
};

// The keys that are backups this feature wrote, oldest first by the time in the name (ties by key,
// so the order is the same on every call). O(n log n) time, O(n) memory: sorts a copy.
export const backupKeysOldestFirst = (
  keyPrefix: string,
  keys: ReadonlyArray<string>,
): Array<string> =>
  keys
    .flatMap((key) => {
      const madeAt = backupTimeOf(keyPrefix, key);
      return madeAt === null ? [] : [{ key, madeAt: madeAt.getTime() }];
    })
    .toSorted((a, b) => a.madeAt - b.madeAt || a.key.localeCompare(b.key, 'en'))
    .map((entry) => entry.key);
