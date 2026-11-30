// cspell:words Thhmmss
import { randomBytes } from 'node:crypto';

/*
 * The names this feature gives its objects, and which of them retention may delete. Imports nothing
 * of the hub: the restore script uses it too.
 *
 * An object is `<prefix>/hub-backup-<UTC yyyymmddThhmmssZ>-<8 hex>.dump.enc` (no leading slash
 * with an empty prefix). Retention and the restore's list match this exact shape directly under
 * the prefix and nothing else, so a file somebody else put in the bucket, or in a folder below the
 * prefix, is never listed as a backup and never deleted.
 */

const NAME_SHAPE =
  /^hub-backup-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{8}\.dump\.enc$/;

const DAY_MS = 24 * 60 * 60 * 1000;

const stamp = (when: Date): string =>
  when
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');

export const listPrefixOf = (keyPrefix: string): string =>
  keyPrefix === '' ? '' : `${keyPrefix}/`;

export const newObjectKey = (keyPrefix: string, startedAt: Date): string =>
  `${listPrefixOf(keyPrefix)}hub-backup-${stamp(startedAt)}-${randomBytes(4).toString('hex')}.dump.enc`;

// When a backup this feature wrote was made, from its name; null for any other key.
export const backupTimeOf = (keyPrefix: string, key: string): Date | null => {
  const listPrefix = listPrefixOf(keyPrefix);
  if (!key.startsWith(listPrefix)) return null;
  const match = NAME_SHAPE.exec(key.slice(listPrefix.length));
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

// The keys that are backups this feature wrote, oldest first (names sort by time).
export const backupKeysOldestFirst = (
  keyPrefix: string,
  keys: ReadonlyArray<string>,
): Array<string> => keys.filter((key) => backupTimeOf(keyPrefix, key) !== null).toSorted();
