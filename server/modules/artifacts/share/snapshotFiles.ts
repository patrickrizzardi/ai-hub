import { randomBytes } from 'node:crypto';
import { chmod, mkdir, rename, unlink, writeFile, readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { LINK_ID_PATTERN, parseSnapshot, snapshotFileName } from '../../../../hub-share/snapshot';
import type { ShareSnapshot } from '../../../../hub-share/snapshot';

/*
 * The hub's half of the folder it shares with hub-share: the hub writes, hub-share mounts it
 * read-only, and no network joins them. One file per share, `<linkId>.json`, holds everything the
 * share serves, so a write is one rename and a reader sees the old file or the new one, never half.
 */

export const shareDataRoot = (): string => {
  const root = resolve(Bun.env['SHARE_DATA_ROOT'] ?? '/share-data');
  if (!isAbsolute(root) || root === '/') {
    throw new Error('SHARE_DATA_ROOT must be an absolute path other than the filesystem root');
  }
  return root;
};

export const newLinkId = (): string => randomBytes(16).toString('base64url');

const snapshotPath = (linkId: string): string => {
  if (!LINK_ID_PATTERN.test(linkId)) throw new Error(`${linkId} is not a link id`);
  return join(shareDataRoot(), snapshotFileName(linkId));
};

// World-readable on purpose: hub-share runs as another user and holds nothing the pages do not.
const FILE_MODE = 0o644;
const FOLDER_MODE = 0o755;

export const writeSnapshot = async (snapshot: ShareSnapshot): Promise<void> => {
  const target = snapshotPath(snapshot.linkId);
  const temporary = join(shareDataRoot(), `.tmp-${randomBytes(8).toString('hex')}`);
  await mkdir(shareDataRoot(), { recursive: true, mode: FOLDER_MODE });
  try {
    await writeFile(temporary, JSON.stringify(snapshot), { mode: FILE_MODE });
    await chmod(temporary, FILE_MODE);
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
};

export const readSnapshot = async (linkId: string): Promise<ShareSnapshot | null> => {
  try {
    return parseSnapshot(await readFile(snapshotPath(linkId), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};

export const removeSnapshot = async (linkId: string): Promise<void> => {
  try {
    await unlink(snapshotPath(linkId));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
};
