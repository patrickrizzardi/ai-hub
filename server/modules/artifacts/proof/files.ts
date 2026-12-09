import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../database/models';
import { isMediaId, mediaDirectory, mediaPath, tempDirectory } from './paths';

export const TEMP_FILE_GRACE_MS = 60 * 60_000;

export const writeTempFile = async (data: Uint8Array): Promise<string> => {
  await mkdir(tempDirectory(), { recursive: true });
  const path = join(tempDirectory(), crypto.randomUUID());
  await writeFile(path, data, { flag: 'wx' });
  return path;
};

export const promoteTempFile = async (tempPath: string, mediaId: string): Promise<void> => {
  await mkdir(mediaDirectory(), { recursive: true });
  await rename(tempPath, mediaPath(mediaId));
};

export const removeTempFiles = async (paths: ReadonlyArray<string>): Promise<void> => {
  await Promise.all(paths.map(async (path) => rm(path, { force: true })));
};

export const removeMediaFiles = async (mediaIds: ReadonlyArray<string>): Promise<void> => {
  await Promise.all(mediaIds.map(async (mediaId) => rm(mediaPath(mediaId), { force: true })));
};

const namesIn = async (directory: string): Promise<Array<string>> => {
  try {
    return await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
};

export interface SweepResult {
  orphanMediaRemoved: number;
  staleTempRemoved: number;
}

export const sweepProofFiles = async (now: Date = new Date()): Promise<SweepResult> => {
  const listedMedia = (await namesIn(mediaDirectory())).filter(isMediaId);
  const rows =
    listedMedia.length === 0
      ? []
      : await sequelize.query<{ id: string }>(
          `SELECT "id" FROM "artifactProofMedia" WHERE "id" = ANY($1::uuid[])`,
          { bind: [listedMedia], type: QueryTypes.SELECT },
        );
  const kept = new Set(rows.map((row) => row.id));
  const orphans = listedMedia.filter((name) => !kept.has(name));
  await removeMediaFiles(orphans);

  let staleTempRemoved = 0;
  for (const name of await namesIn(tempDirectory())) {
    const path = join(tempDirectory(), name);
    const info = await stat(path).catch(() => null);
    if (info === null || now.getTime() - info.mtimeMs < TEMP_FILE_GRACE_MS) continue;
    await rm(path, { force: true });
    staleTempRemoved += 1;
  }
  return { orphanMediaRemoved: orphans.length, staleTempRemoved };
};
