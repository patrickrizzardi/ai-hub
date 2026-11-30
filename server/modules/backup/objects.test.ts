import { describe, expect, test } from 'bun:test';
import { backupKeysOldestFirst, backupTimeOf, expiredKeys, newObjectKey } from './objects';

/*
 * Which objects retention may delete (objects.ts): High tier (it deletes data from the bucket). Each
 * test names the bug it catches.
 */

const now = new Date('2026-11-30T03:00:00Z');
const named = (prefix: string, when: string): string =>
  `${prefix === '' ? '' : `${prefix}/`}hub-backup-${when}-0a1b2c3d.dump.enc`;

// the format backups were named in before the readable one: still read, never written
const namedOld = named;
const namedNew = (prefix: string, when: string): string =>
  `${prefix === '' ? '' : `${prefix}/`}hub-backup-${when}-0a1b2c3d.dump.enc`;

describe('backup object names', () => {
  // Bug caught: a name that does not round-trip, so retention reads the wrong age; a colon in the
  // name (a file that cannot be saved on Windows); the old compact format written again.
  test('a new key is dashes only, carries its time and is read back under the same prefix', () => {
    const key = newObjectKey('hub/prod', new Date('2026-11-30T17:44:13.456Z'));
    expect(key).toMatch(/^hub\/prod\/hub-backup-2026-11-30-T-17-44-13Z-[0-9a-f]{8}\.dump\.enc$/);
    expect(key).not.toContain(':');
    expect(backupTimeOf('hub/prod', key)?.toISOString()).toBe('2026-11-30T17:44:13.000Z');
    expect(newObjectKey('', now)).toMatch(/^hub-backup-2026-11-30-T-03-00-00Z-/);
  });

  // Bug caught, per row: a format that stops being read (old backups orphaned: never deleted, never
  // restorable by "latest"), a read of the wrong time, or a near-miss shape read as a backup.
  test.each([
    ['the new format', namedNew('hub', '2026-11-30-T-17-44-13Z'), '2026-11-30T17:44:13.000Z'],
    ['the old format', namedOld('hub', '20261130T174413Z'), '2026-11-30T17:44:13.000Z'],
    [
      'the new format at the root',
      namedNew('', '2026-01-02-T-03-04-05Z'),
      '2026-01-02T03:04:05.000Z',
    ],
    ['an impossible month, new format', namedNew('hub', '2026-13-01-T-00-00-00Z'), null],
    ['an impossible hour, new format', namedNew('hub', '2026-11-30-T-25-00-00Z'), null],
    ['colons in the time', 'hub/hub-backup-2026-11-30-T-17:44:13Z-0a1b2c3d.dump.enc', null],
    ['the two formats mixed', 'hub/hub-backup-2026-11-30T174413Z-0a1b2c3d.dump.enc', null],
    [
      'a new-format time with no T dashes',
      'hub/hub-backup-2026-11-30T17-44-13Z-0a1b2c3d.dump.enc',
      null,
    ],
    ['no random part', 'hub/hub-backup-2026-11-30-T-17-44-13Z.dump.enc', null],
  ])('%s', (_name, key, madeAt) => {
    expect(backupTimeOf(key.startsWith('hub/') ? 'hub' : '', key)?.toISOString() ?? null).toBe(
      madeAt,
    );
  });
});

describe('backupKeysOldestFirst', () => {
  // Bug caught: ordering by name. The formats do not sort together ('-' sorts before '0'), so the
  // newest backup was not the last, and the restore's "latest" restored an old one.
  test('orders by the time in the name across both formats, and drops names that are not backups', () => {
    const oldFormat = namedOld('hub', '20261129T030000Z');
    const newerNewFormat = namedNew('hub', '2026-11-30-T-03-00-00Z');
    const olderNewFormat = namedNew('hub', '2026-11-28-T-03-00-00Z');
    const sameSecondLater = namedNew('hub', '2026-11-30-T-03-00-00Z').replace('0a1b', '0a1c');
    const keys = [newerNewFormat, 'hub/notes.txt', oldFormat, sameSecondLater, olderNewFormat];
    expect(backupKeysOldestFirst('hub', keys)).toEqual([
      olderNewFormat,
      oldFormat,
      newerNewFormat,
      sameSecondLater,
    ]);
    expect(backupKeysOldestFirst('hub', keys.toReversed()).at(-1)).toBe(sameSecondLater);
    // string order puts the older old-format name after the newer new-format one
    expect([oldFormat, newerNewFormat].toSorted().at(-1)).toBe(oldFormat);
  });
});

describe('expiredKeys', () => {
  const options = { keyPrefix: 'hub', keep: 'hub/keep-me', now, retentionDays: 14 };
  // Bug caught, per row: deleting something this feature did not write (another file, another
  // folder, another prefix, a malformed name, an impossible date), deleting the object just made,
  // deleting inside the retention (a day short, exactly the boundary), or keeping a backup past it.
  test.each([
    ['older than the retention', named('hub', '20261115T025959Z'), true],
    ['exactly the retention old', named('hub', '20261116T030000Z'), false],
    ['one second inside the retention', named('hub', '20261116T030001Z'), false],
    ['a very old backup', named('hub', '20200101T000000Z'), true],
    ['new format older than the retention', namedNew('hub', '2026-11-15-T-02-59-59Z'), true],
    ['new format exactly the retention old', namedNew('hub', '2026-11-16-T-03-00-00Z'), false],
    ['new format inside the retention', namedNew('hub', '2026-11-29-T-03-00-00Z'), false],
    [
      'a new-format name in a folder below the prefix',
      'hub/old/hub-backup-2020-01-01-T-00-00-00Z-0a1b2c3d.dump.enc',
      false,
    ],
    [
      'a new-format name with colons (never written by the hub)',
      'hub/hub-backup-2020-01-01-T-00:00:00Z-0a1b2c3d.dump.enc',
      false,
    ],
    ['a file of someone else under the prefix', 'hub/notes.txt', false],
    [
      'a backup-shaped name in a folder below the prefix',
      'hub/old/hub-backup-20200101T000000Z-0a1b2c3d.dump.enc',
      false,
    ],
    ['a backup-shaped name under another prefix', named('other', '20200101T000000Z'), false],
    ['a backup-shaped name with no prefix', named('', '20200101T000000Z'), false],
    ['a name with a different extension', 'hub/hub-backup-20200101T000000Z-0a1b2c3d.dump', false],
    ['a name with an impossible month', 'hub/hub-backup-20201301T000000Z-0a1b2c3d.dump.enc', false],
    ['the key to keep, however old', 'hub/keep-me', false],
  ])('%s', (_name, key, deleted) => {
    expect(expiredKeys({ ...options, keys: [key] })).toEqual(deleted ? [key] : []);
  });

  test('the kept key is never deleted even when it looks expired', () => {
    const key = named('hub', '20200101T000000Z');
    expect(expiredKeys({ ...options, keep: key, keys: [key] })).toEqual([]);
  });

  test('an empty prefix matches only keys at the bucket root', () => {
    const root = named('', '20200101T000000Z');
    const deep = `sub/${root}`;
    expect(expiredKeys({ ...options, keyPrefix: '', keep: 'x', keys: [root, deep] })).toEqual([
      root,
    ]);
  });
});
