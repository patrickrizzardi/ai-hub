import { cp, copyFile, lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { removeTree } from './removeTree';

const JSON_START = new Set(['{', '[']);

const isTornJson = async (path: string): Promise<boolean> => {
  const text = await readFile(path, 'utf8');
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
  if (await isTornJson(source)) {
    console.error(`Not publishing ${source} to the project cache: it is not complete JSON`);
    return;
  }
  const staged = join(folder, `.${crypto.randomUUID()}.tmp`);
  await copyFile(source, staged);
  await rename(staged, target);
};

const publishFolder = async (source: string, target: string, folder: string): Promise<void> => {
  const staged = join(folder, `.${crypto.randomUUID()}.tmp`);
  const replaced = join(folder, `.${crypto.randomUUID()}.old`);
  await cp(source, staged, { recursive: true, preserveTimestamps: true });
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
