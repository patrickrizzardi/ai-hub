import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadPackage } from './fetchedOpenssh';
import type { PinnedDebianPackage } from './fetchedOpenssh';

const PINNED_BYTES = new TextEncoder().encode('the package the pin was taken from');
const SWAPPED_BYTES = new TextEncoder().encode('different bytes a tampered mirror serves');

const pinned: PinnedDebianPackage = {
  poolPath: 'o/openssh/openssh-client_pinned_amd64.deb',
  sha256: createHash('sha256').update(PINNED_BYTES).digest('hex'),
};

const downloadFolders: Array<string> = [];

const newDownloadFolder = async (): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), 'fetched-openssh-test-'));
  downloadFolders.push(folder);
  return folder;
};

afterEach(async () => {
  await Promise.all(
    downloadFolders.splice(0).map(async (folder) => rm(folder, { recursive: true })),
  );
});

describe('downloading a pinned Debian package', () => {
  // High tier (untrusted input: downloaded bytes are executed). Bug caught: a download whose bytes
  // do not match the pinned sha256 being written out to be unpacked and run.
  test('refuses bytes that do not match the pin and leaves nothing in the folder', async () => {
    const folder = await newDownloadFolder();
    const fetched = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(SWAPPED_BYTES));
    try {
      const error = await downloadPackage(pinned, folder).then(
        () => null,
        (rejection: unknown) => rejection,
      );
      expect(String(error)).toContain('refusing to unpack it');
      expect(String(error)).toContain(pinned.sha256);
    } finally {
      fetched.mockRestore();
    }
    expect(await readdir(folder)).toEqual([]);
  });

  test('writes bytes that match the pin, under the package file name', async () => {
    const folder = await newDownloadFolder();
    const fetched = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(PINNED_BYTES));
    try {
      const written = await downloadPackage(pinned, folder);
      expect(written).toBe(join(folder, 'openssh-client_pinned_amd64.deb'));
      expect(await Bun.file(written).bytes()).toEqual(PINNED_BYTES);
    } finally {
      fetched.mockRestore();
    }
  });
});
