import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { removeTree } from './removeTree';
import {
  FLATTENED_UNITS,
  PROJECT_CACHE_CAP_BYTES,
  PROJECT_CACHE_EVICT_TO_BYTES,
  PROJECT_CACHE_IN_USE_MS,
  PROJECT_CACHE_SCAN_INTERVAL_MS,
} from './projectCacheConfig';

export interface CacheUnit {
  path: string;
  bytes: number;
  usedMs: number;
}

export interface UnitPolicy {
  capBytes: number;
  evictToBytes: number;
  inUseMs: number;
  now: number;
}

export interface EvictionPolicy extends UnitPolicy {
  scanIntervalMs: number;
}

const BLOCK_BYTES = 512;

const measure = async (path: string): Promise<{ bytes: number; usedMs: number }> => {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (info === null) return { bytes: 0, usedMs: 0 };
  let bytes = info.blocks * BLOCK_BYTES;
  if (!info.isDirectory()) return { bytes, usedMs: Math.max(info.atimeMs, info.mtimeMs) };
  let usedMs = info.mtimeMs;
  const names = await readdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const children = await Promise.all(names.map(async (name) => measure(join(path, name))));
  for (const child of children) {
    bytes += child.bytes;
    usedMs = Math.max(usedMs, child.usedMs);
  }
  return { bytes, usedMs };
};

const unitPaths = async (dir: string): Promise<Array<string>> => {
  const paths: Array<string> = [];
  for (const name of await readdir(dir)) {
    if (!FLATTENED_UNITS.includes(name)) {
      paths.push(join(dir, name));
      continue;
    }
    for (const inner of await readdir(join(dir, name))) paths.push(join(dir, name, inner));
  }
  return paths;
};

export const scanUnits = async (dir: string): Promise<Array<CacheUnit>> =>
  Promise.all((await unitPaths(dir)).map(async (path) => ({ path, ...(await measure(path)) })));

export const unitsToEvict = (
  units: ReadonlyArray<CacheUnit>,
  { capBytes, evictToBytes, inUseMs, now }: UnitPolicy,
): Array<CacheUnit> => {
  let total = units.reduce((sum, unit) => sum + unit.bytes, 0);
  if (total <= capBytes) return [];
  const evicted: Array<CacheUnit> = [];
  const oldestFirst = units.toSorted((a, b) => a.usedMs - b.usedMs);
  for (const unit of oldestFirst) {
    if (total <= evictToBytes) break;
    if (unit.usedMs > now - inUseMs) break;
    evicted.push(unit);
    total -= unit.bytes;
  }
  return evicted;
};

const DEFAULT_POLICY = {
  capBytes: PROJECT_CACHE_CAP_BYTES,
  evictToBytes: PROJECT_CACHE_EVICT_TO_BYTES,
  inUseMs: PROJECT_CACHE_IN_USE_MS,
  scanIntervalMs: PROJECT_CACHE_SCAN_INTERVAL_MS,
};

const lastScanMs = new Map<string, number>();
const running = new Map<string, Promise<Array<string>>>();

export const evictProjectCache = async (
  projectId: number,
  dir: string,
  policy: Partial<EvictionPolicy> = {},
): Promise<Array<string>> => {
  const settled = { ...DEFAULT_POLICY, now: Date.now(), ...policy };
  const pending = running.get(dir);
  if (pending !== undefined) return pending;
  const last = lastScanMs.get(dir);
  if (last !== undefined && settled.now - last < settled.scanIntervalMs) return [];
  const run = (async (): Promise<Array<string>> => {
    const units = await scanUnits(dir);
    const evicted = unitsToEvict(units, settled);
    for (const unit of evicted) await removeTree(unit.path);
    lastScanMs.set(dir, settled.now);
    if (evicted.length > 0) {
      console.error(
        `Project ${projectId}'s cache was over its cap: evicted ${evicted.map(({ path }) => path).join(', ')}`,
      );
    }
    return evicted.map(({ path }) => path);
  })().finally(() => {
    running.delete(dir);
  });
  running.set(dir, run);
  return run;
};
