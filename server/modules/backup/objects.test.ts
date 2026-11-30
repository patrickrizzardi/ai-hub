import { describe, expect, test } from 'bun:test';
import { backupTimeOf, expiredKeys, newObjectKey } from './objects';

/*
 * Which objects retention may delete (objects.ts): High tier (it deletes data from the bucket). Each
 * test names the bug it catches.
 */

const now = new Date('2026-11-30T03:00:00Z');
const named = (prefix: string, when: string): string =>
  `${prefix === '' ? '' : `${prefix}/`}hub-backup-${when}-0a1b2c3d.dump.enc`;

describe('backup object names', () => {
  // Bug caught: a name that does not round-trip, so retention reads the wrong age
  test('a new key carries its time and is read back under the same prefix', () => {
    const key = newObjectKey('hub/prod', new Date('2026-11-30T03:00:07.456Z'));
    expect(key).toMatch(/^hub\/prod\/hub-backup-20261130T030007Z-[0-9a-f]{8}\.dump\.enc$/);
    expect(backupTimeOf('hub/prod', key)?.toISOString()).toBe('2026-11-30T03:00:07.000Z');
    expect(newObjectKey('', now)).toMatch(/^hub-backup-20261130T030000Z-/);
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
