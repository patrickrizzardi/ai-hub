import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { evictProjectCache, scanUnits, unitsToEvict } from './projectCacheEvict';

const KIB = 1024;
const HOUR_MS = 60 * 60_000;
const NOW = Date.parse('2026-12-09T12:00:00Z');

let cacheDir = '';

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'project-cache-evict-'));
});

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
});

const unit = async (parts: Array<string>, kib: number, usedHoursAgo: number): Promise<string> => {
  const folder = join(cacheDir, ...parts);
  await mkdir(folder, { recursive: true });
  const file = join(folder, 'data');
  await writeFile(file, Buffer.alloc(kib * KIB, 1));
  const used = new Date(NOW - usedHoursAgo * HOUR_MS);
  await utimes(file, used, used);
  for (let depth = 1; depth <= parts.length; depth += 1) {
    await utimes(join(cacheDir, ...parts.slice(0, depth)), used, used);
  }
  return folder;
};

const policy = { capBytes: 100 * KIB, evictToBytes: 90 * KIB, inUseMs: HOUR_MS, now: NOW };

test('under the cap nothing is evicted', async () => {
  await unit(['bun'], 40, 50);
  await unit(['elan'], 40, 40);
  expect(await evictProjectCache(1, cacheDir, { ...policy, scanIntervalMs: 0 })).toEqual([]);
  expect(await readdir(cacheDir)).toEqual(expect.arrayContaining(['bun', 'elan']));
});

test('over the cap the least recently used units go first, until under the target', async () => {
  const oldest = await unit(['bun'], 50, 72);
  const middle = await unit(['elan'], 50, 48);
  const newest = await unit(['npm'], 50, 24);
  const evicted = await evictProjectCache(2, cacheDir, { ...policy, scanIntervalMs: 0 });
  expect(evicted).toEqual([oldest, middle]);
  expect(await readdir(cacheDir)).toEqual([basename(newest)]);
});

test('the xdg and worktree-dot-cache folders are evicted per tool, never whole', async () => {
  const oldTool = await unit(['xdg', 'oxlint'], 60, 90);
  await unit(['xdg', 'cspell'], 60, 2);
  await unit(['worktree-dot-cache', 'prettier'], 5, 1);
  const evicted = await evictProjectCache(3, cacheDir, { ...policy, scanIntervalMs: 0 });
  expect(evicted).toEqual([oldTool]);
  expect((await readdir(join(cacheDir, 'xdg'))).toSorted()).toEqual(['cspell']);
  expect(await readdir(join(cacheDir, 'worktree-dot-cache'))).toEqual(['prettier']);
});

test('a unit used within the in-use window is never evicted, so the cap can stay exceeded', async () => {
  await unit(['bun'], 80, 0.2);
  await unit(['elan'], 80, 0.1);
  expect(await evictProjectCache(4, cacheDir, { ...policy, scanIntervalMs: 0 })).toEqual([]);
});

test('a unit counts as used when any file inside it was used recently', async () => {
  const folder = await unit(['bun'], 80, 100);
  await unit(['elan'], 80, 100);
  const recent = join(folder, 'recent');
  await writeFile(recent, 'x');
  await utimes(recent, new Date(NOW - 60_000), new Date(NOW - 60_000));
  const units = await scanUnits(cacheDir);
  const evicted = unitsToEvict(units, policy).map(({ path }) => path);
  expect(evicted).toEqual([join(cacheDir, 'elan')]);
});

test('a second call inside the scan interval does nothing, and concurrent calls share one scan', async () => {
  await unit(['bun'], 60, 50);
  await unit(['elan'], 60, 40);
  const interval = { ...policy, scanIntervalMs: HOUR_MS };
  const [first, second] = await Promise.all([
    evictProjectCache(5, cacheDir, interval),
    evictProjectCache(5, cacheDir, interval),
  ]);
  expect(first).toEqual(second);
  expect(first).toHaveLength(1);
  await unit(['npm'], 90, 30);
  expect(await evictProjectCache(5, cacheDir, interval)).toEqual([]);
});

test('read-only folders an agent left in a unit are removed too', async () => {
  const folder = await unit(['go', 'pkg'], 70, 80);
  const { chmod } = await import('node:fs/promises');
  await chmod(join(folder, 'data'), 0o444);
  await chmod(folder, 0o555);
  await unit(['npm'], 70, 40);
  const evicted = await evictProjectCache(6, cacheDir, { ...policy, scanIntervalMs: 0 });
  expect(evicted).toEqual([join(cacheDir, 'go')]);
  expect(await readdir(cacheDir)).toEqual(['npm']);
});

test("a folder's own access time is ignored, so scanning a unit never makes it look used", async () => {
  const folder = await unit(['bun'], 10, 100);
  const file = join(folder, 'data');
  await utimes(folder, new Date(NOW), new Date(NOW - 100 * HOUR_MS));
  await utimes(file, new Date(NOW - 100 * HOUR_MS), new Date(NOW - 100 * HOUR_MS));
  const [scanned] = await scanUnits(cacheDir);
  expect(scanned?.usedMs).toBe(NOW - 100 * HOUR_MS);
});
