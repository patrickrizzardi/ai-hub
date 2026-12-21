import { randomBytes } from 'node:crypto';
import { chmod, mkdir, rename, unlink, writeFile, readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { LINK_ID_PATTERN, parseSnapshot, snapshotFileName } from '../../../../hub-share/snapshot';
import type { ShareSnapshot } from '../../../../hub-share/snapshot';
import { ArtifactError } from '../errors';

const shareDataRoot = (): string => {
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

const FILE_MODE = 0o644;
const FOLDER_MODE = 0o755;

export class ShareWriteError extends ArtifactError {}

const writeFailureReason = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException).code ?? '';
  if (code === 'ENOSPC') return 'the disk holding the share folder is full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return 'the hub is not allowed to write to the share folder';
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return 'the share folder is missing or is not a folder';
  }
  return `an unexpected error (${code === '' ? 'no error code' : code}); see the hub log`;
};

const writeSnapshotFile = async (snapshot: ShareSnapshot): Promise<void> => {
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

export const writeSnapshot = async (snapshot: ShareSnapshot): Promise<void> => {
  try {
    await writeSnapshotFile(snapshot);
  } catch (error) {
    throw new ShareWriteError(
      `The share file could not be written: ${writeFailureReason(error)}`,
      'conflict',
      { cause: error },
    );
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
