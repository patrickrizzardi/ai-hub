import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipball } from '../../test/fakeVendor';
import type { ZipItem } from '../../test/fakeVendor';
import { ToolchainsError } from './errors';
import { forceRemove } from './tree';
import { unzip } from './zip';

/*
 * The hub's own zip reader (zip.ts), called as the installer calls it, on zips built byte by byte
 * (fakeVendor.ts zipball) and damaged where a test says. High tier: it has no tar behind it, and
 * what it reads is an archive that Chrome for Testing and the fonts' projects publish, pinned by a
 * checksum that proves integrity and not authenticity.
 *
 * More than eight cases, each a refusal in zip.ts that no other row reaches (the parked ledger's
 * "tests the review found missing", whose trigger the Inkscape definition fired by taking the fonts'
 * zip): fourteen ways a zip can be refused, each its own check, and the one `member` filter that
 * keeps a prefix lookalike out. The installer's own rows (install.test.ts, "a hostile zip") hold
 * the ones that reach it through a whole install.
 */

let work: string;
let into: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'zip-test-'));
  into = join(work, 'into');
  mkdirSync(into);
});

afterEach(async () => {
  await forceRemove(work);
});

const options = (bytes: Uint8Array, change: Partial<Parameters<typeof unzip>[0]> = {}) => {
  const file = join(work, 'archive.zip');
  writeFileSync(file, bytes);
  return {
    file,
    into,
    url: 'https://example.test/archive.zip',
    label: 'Test',
    strip: 0,
    member: null,
    capBytes: 1024 * 1024,
    ms: 10_000,
    ...change,
  };
};

// The zip with `edit` applied to its bytes, given the offset of its end record.
const patched = (zip: Uint8Array, edit: (bytes: Buffer, end: number) => void): Uint8Array => {
  const bytes = Buffer.from(zip);
  edit(bytes, bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])));
  return bytes;
};

const one = (item: ZipItem, name = 'top/a.txt'): Uint8Array => zipball([[name, item]]);

describe('a zip the reader refuses', () => {
  /*
   * Bug caught, one per row (High): an entry the reader would write out as garbage or let through:
   * an encrypted one (its bytes are ciphertext), one packed by a method the reader cannot inflate
   * (bzip2, LZMA), a zip64 or split archive read as a short one, a file that is not a zip, a central
   * directory that is damaged, an entry shorter than its header says (a truncated download whose
   * pin was computed from the truncated file), a name that is a backslash path, holds a NUL, or has
   * a `.` or an empty folder, a file nothing could read (mode 0200), and an unpack that runs past
   * its time.
   */
  test.each<[string, () => Uint8Array, Partial<Parameters<typeof unzip>[0]>, string]>([
    ['an encrypted entry', () => one({ text: 'x', encrypted: true }), {}, 'top/a.txt is encrypted'],
    [
      'a method that is not stored or deflate',
      () => one({ text: 'x', method: 12 }),
      {},
      'top/a.txt is packed with method 12, not stored or deflate',
    ],
    [
      'a zip64 archive',
      () =>
        patched(one('x'), (bytes, end) => {
          bytes.writeUInt16LE(0xff_ff, end + 10);
        }),
      {},
      'it is a zip64 archive',
    ],
    [
      'an archive split over several disks',
      () =>
        patched(one('x'), (bytes, end) => {
          bytes.writeUInt16LE(1, end + 4);
        }),
      {},
      'it is split over several disks',
    ],
    [
      'a file that is not a zip',
      () => Buffer.from('this is not a zip archive, only text'),
      {},
      'it is not a zip archive',
    ],
    [
      'a damaged central directory',
      () =>
        patched(one('x'), (bytes) => {
          bytes[bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))] = 0;
        }),
      {},
      'its central directory is damaged',
    ],
    [
      'an entry shorter than its header says',
      () => one({ text: 'abc', size: 10 }),
      {},
      'top/a.txt is 3 bytes, not the 10 it declares',
    ],
    [
      'a file whose mode its owner cannot read',
      () => one({ text: 'x', mode: 0o200 }),
      {},
      'top/a.txt has a mode its owner cannot read',
    ],
    [
      'a name with a backslash',
      () => one('x', 'top\\a.txt'),
      {},
      'is not a path inside the install',
    ],
    ['a name with a NUL', () => one('x', 'top/a\0b'), {}, 'is not a path inside the install'],
    ['a name with a . folder', () => one('x', 'top/./a'), {}, 'is not a path inside the install'],
    [
      'a name with an empty folder',
      () => one('x', 'top//a'),
      {},
      'is not a path inside the install',
    ],
    [
      'an unpack that runs past its time',
      () => one('abc'),
      { ms: 0, deadline: AbortSignal.abort() },
      'took longer than 0 s',
    ],
  ])('%s', async (_name, bytes, change, says) => {
    const error = await unzip(options(bytes(), change)).then(
      () => null,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(ToolchainsError);
    expect((error as ToolchainsError).code).toBe('archiveRefused');
    expect((error as ToolchainsError).message).toContain(says);
  });
});

// Bug caught (High): the `member` filter matching by prefix alone, so a Rust-style component
// unpack of `top/keep` also takes `top/keep.txt`, or the entries outside it, into the install.
test('member keeps the folder asked for and a prefix lookalike out', async () => {
  const items: Array<[string, ZipItem]> = [
    ['top/', ''],
    ['top/keep/', ''],
    ['top/keep/a.txt', 'alpha'],
    ['top/other/b.txt', 'beta'],
    ['top/keep.txt', 'lookalike'],
  ];
  await unzip(options(zipball(items), { strip: 1, member: 'top/keep' }));

  expect(readFileSync(join(into, 'keep/a.txt'), 'utf8')).toBe('alpha');
  expect(existsSync(join(into, 'other'))).toBe(false);
  expect(existsSync(join(into, 'keep.txt'))).toBe(false);
});
