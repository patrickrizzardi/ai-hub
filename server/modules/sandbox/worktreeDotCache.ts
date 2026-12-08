import { constants } from 'node:fs';
import { cp, lstat, mkdir, open, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { removeTree } from './removeTree';

const JSON_START = new Set(['{', '[']);

const isTornJson = (text: string): boolean => {
  const [first] = text.trimStart();
  if (text.length === 0) return true;
  if (first === undefined || !JSON_START.has(first)) return false;
  try {
    JSON.parse(text);
    return false;
  } catch {
    return true;
  }
};

// oxlint-disable-next-line no-bitwise -- open's flags are a bit set
const NO_FOLLOW_FILE = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
// oxlint-disable-next-line no-bitwise -- open's flags are a bit set
const NO_FOLLOW_FOLDER = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY;
const NOT_COPIED = new Set(['ELOOP', 'ENOENT', 'ENOTDIR', 'ENXIO']);

const openNoFollow = async (path: string, flags: number): Promise<FileHandle | null> => {
  try {
    return await open(path, flags);
  } catch (error) {
    if (NOT_COPIED.has((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
};

const readFileNoFollow = async (path: string): Promise<Buffer | null> => {
  const handle = await openNoFollow(path, NO_FOLLOW_FILE);
  if (handle === null) return null;
  try {
    if (!(await handle.stat()).isFile()) return null;
    return await handle.readFile();
  } finally {
    await handle.close();
  }
};

const PERMISSION_BITS = 0o777;

const copyTreeNoFollow = async (source: string, target: string): Promise<boolean> => {
  const info = await lstat(source).catch(() => null);
  if (info === null || info.isSymbolicLink()) return false;
  // oxlint-disable-next-line no-bitwise -- a mode is a bit set
  const mode = info.mode & PERMISSION_BITS;
  if (!info.isDirectory()) {
    const bytes = await readFileNoFollow(source);
    if (bytes === null) return false;
    await writeFile(target, bytes, { mode });
    await utimes(target, info.atime, info.mtime);
    return true;
  }
  const folder = await openNoFollow(source, NO_FOLLOW_FOLDER);
  if (folder === null) return false;
  try {
    const self = `/proc/self/fd/${folder.fd}`;
    await mkdir(target, { mode: 0o700 });
    for (const name of await readdir(self)) {
      await copyTreeNoFollow(join(self, name), join(target, name));
    }
    await utimes(target, info.atime, info.mtime);
    return true;
  } finally {
    await folder.close();
  }
};

const newestWriteMs = async (path: string): Promise<number> => {
  const info = await lstat(path);
  if (!info.isDirectory()) return info.mtimeMs;
  const names = await readdir(path);
  const inner = await Promise.all(names.map(async (name) => newestWriteMs(join(path, name))));
  return Math.max(info.mtimeMs, ...inner);
};

export type SeededWrites = Map<string, number>;

const writesIn = async (dir: string): Promise<SeededWrites> => {
  const names = await readdir(dir);
  const writes = await Promise.all(names.map(async (name) => newestWriteMs(join(dir, name))));
  return new Map(names.map((name, position) => [name, writes[position] ?? 0]));
};

const STAGING_NAME = /^\..+\.(tmp|old)$/;
const SEED_ATTEMPTS = 3;

const isPublishStaging = (sharedDir: string, source: string): boolean =>
  dirname(source) === sharedDir && STAGING_NAME.test(basename(source));

export const seedDotCache = async (
  sharedDir: string,
  privateDir: string,
): Promise<SeededWrites> => {
  for (let attempt = 1; ; attempt += 1) {
    await rm(privateDir, { recursive: true, force: true });
    await mkdir(privateDir, { recursive: true, mode: 0o700 });
    try {
      await cp(sharedDir, privateDir, {
        recursive: true,
        preserveTimestamps: true,
        filter: (source) => !isPublishStaging(sharedDir, source),
      });
      return await writesIn(privateDir);
    } catch (error) {
      const vanishedMidCopy = (error as NodeJS.ErrnoException).code === 'ENOENT';
      if (!vanishedMidCopy || attempt === SEED_ATTEMPTS) throw error;
    }
  }
};

const publishFile = async (source: string, target: string, folder: string): Promise<void> => {
  const bytes = await readFileNoFollow(source);
  if (bytes === null) return;
  if (isTornJson(bytes.toString('utf8'))) {
    console.error(`Not publishing ${source} to the project cache: it is not complete JSON`);
    return;
  }
  const staged = join(folder, `.${crypto.randomUUID()}.tmp`);
  await writeFile(staged, bytes, { mode: 0o600 });
  await rename(staged, target);
};

const publishFolder = async (source: string, target: string, folder: string): Promise<void> => {
  const staged = join(folder, `.${crypto.randomUUID()}.tmp`);
  const replaced = join(folder, `.${crypto.randomUUID()}.old`);
  if (!(await copyTreeNoFollow(source, staged))) return;
  await rename(target, replaced).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  await rename(staged, target);
  await removeTree(replaced);
};

export const publishDotCache = async (
  privateDir: string,
  sharedDir: string,
  seeded: SeededWrites,
): Promise<void> => {
  for (const name of await readdir(privateDir)) {
    const source = join(privateDir, name);
    const info = await lstat(source);
    if (info.isSymbolicLink()) continue;
    if ((await newestWriteMs(source)) === seeded.get(name)) continue;
    const target = join(sharedDir, name);
    if (info.isDirectory()) await publishFolder(source, target, sharedDir);
    else await publishFile(source, target, sharedDir);
  }
};

export const dropDotCache = async (privateDir: string): Promise<void> => {
  await rm(privateDir, { recursive: true, force: true }).catch(async () => removeTree(privateDir));
};
