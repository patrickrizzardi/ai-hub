import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import * as realConfig from './projectCacheConfig';

// a cap a few kilobytes of files pass, and no wait between two trims of one project's cache, so the
// real trim can be seen on disk; imported after the override because the trim reads the cap once
await mock.module('./projectCacheConfig', () => ({
  ...realConfig,
  PROJECT_CACHE_CAP_BYTES: 1024,
  PROJECT_CACHE_EVICT_TO_BYTES: 512,
  PROJECT_CACHE_SCAN_INTERVAL_MS: 0,
}));
const { prepareProjectCache, projectCacheMounts } = await import('./projectCache');
const { removeProjectCaches } = await import('../toolchains/launch');

const previous = Bun.env['TOOLCHAINS_ROOT'];
let root = '';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'project-cache-'));
  Bun.env['TOOLCHAINS_ROOT'] = root;
});

afterEach(async () => {
  if (previous === undefined) delete Bun.env['TOOLCHAINS_ROOT'];
  else Bun.env['TOOLCHAINS_ROOT'] = previous;
  await rm(root, { recursive: true, force: true });
});

const launchOf = async (projectId: number) => {
  const cache = await prepareProjectCache({ projectId, writable: true });
  if (cache === null) throw new Error('no cache');
  return cache;
};

const sharedDotCache = (projectId: number): string =>
  join(root, '.project-cache', `${projectId}.dot-cache`);

test('a launch with no project or a read-only folder gets no cache', async () => {
  expect(await prepareProjectCache({ projectId: null, writable: true })).toBeNull();
  expect(await prepareProjectCache({ projectId: 3, writable: false })).toBeNull();
});

test('each project has its own cache folder, and a launch binds only its project', async () => {
  const [one, two] = await Promise.all([launchOf(1), launchOf(2)]);
  expect(one.dir).not.toBe(two.dir);
  const mounts = projectCacheMounts(one, { cwd: '/w/a', cwdAt: '/work/repo', readOnly: false });
  expect(mounts.binds).toEqual([{ path: one.dir, readOnly: false, at: '/cache' }]);
  expect(mounts.insideProject).toEqual([
    { path: one.dotCacheDir, readOnly: false, at: '/work/repo/.cache' },
    { path: one.dotCacheDir, readOnly: false, at: '/w/a/.cache' },
  ]);
  expect(mounts.env['BUN_INSTALL_CACHE_DIR']).toBe('/cache/bun');
  expect(mounts.env['XDG_CACHE_HOME']).toBe('/cache/xdg');
  await Promise.all([one.release(), two.release()]);
});

test('a launch starts from the project .cache and publishes what it wrote when it ends', async () => {
  await mkdir(sharedDotCache(5), { recursive: true });
  await writeFile(join(sharedDotCache(5), 'prettier'), '{"a":1}');
  const first = await launchOf(5);
  expect(await readFile(join(first.dotCacheDir, 'prettier'), 'utf8')).toBe('{"a":1}');
  await writeFile(join(first.dotCacheDir, 'prettier'), '{"a":1,"b":2}');
  await writeFile(join(first.dotCacheDir, 'cspell'), '{"c":3}');
  await first.release();
  expect(await readFile(join(sharedDotCache(5), 'prettier'), 'utf8')).toBe('{"a":1,"b":2}');
  expect(await readFile(join(sharedDotCache(5), 'cspell'), 'utf8')).toBe('{"c":3}');
  const second = await launchOf(5);
  expect(await readFile(join(second.dotCacheDir, 'cspell'), 'utf8')).toBe('{"c":3}');
  await second.release();
});

test('a torn JSON file, from a process stopped mid-write, never reaches the project cache', async () => {
  await mkdir(sharedDotCache(6), { recursive: true });
  await writeFile(join(sharedDotCache(6), 'prettier'), '{"good":true}');
  const launch = await launchOf(6);
  await writeFile(join(launch.dotCacheDir, 'prettier'), '{"good":tr');
  await writeFile(join(launch.dotCacheDir, 'cspell'), '');
  await launch.release();
  expect(await readFile(join(sharedDotCache(6), 'prettier'), 'utf8')).toBe('{"good":true}');
  expect(await readdir(sharedDotCache(6))).toEqual(['prettier']);
});

test('two launches at once keep their own copies, and the last to end wins whole', async () => {
  const [left, right] = await Promise.all([launchOf(7), launchOf(7)]);
  expect(left.dotCacheDir).not.toBe(right.dotCacheDir);
  await writeFile(join(left.dotCacheDir, 'prettier'), '{"from":"left"}');
  await writeFile(join(right.dotCacheDir, 'prettier'), '{"from":"right"}');
  await Promise.all([left.release(), right.release()]);
  expect(JSON.parse(await readFile(join(sharedDotCache(7), 'prettier'), 'utf8'))).toMatchObject({
    from: expect.stringMatching(/left|right/),
  });
  expect(await readdir(join(root, '.project-cache', '7.launches'))).toEqual([]);
});

test('a folder a tool wrote in .cache is published whole', async () => {
  const launch = await launchOf(8);
  await mkdir(join(launch.dotCacheDir, 'oxlint', 'deep'), { recursive: true });
  await writeFile(join(launch.dotCacheDir, 'oxlint', 'deep', 'entry'), 'binary-ish');
  await launch.release();
  expect(await readFile(join(sharedDotCache(8), 'oxlint', 'deep', 'entry'), 'utf8')).toBe(
    'binary-ish',
  );
});

test('a launch folder left by a hub that stopped is swept at the next launch', async () => {
  await mkdir(join(root, '.project-cache', '9.launches', 'left-behind'), { recursive: true });
  const launch = await launchOf(9);
  expect(await readdir(join(root, '.project-cache', '9.launches'))).toEqual([
    basename(launch.dotCacheDir),
  ]);
  await launch.release();
});

test('a launch that changed nothing does not publish over what another launch published meanwhile', async () => {
  await mkdir(join(sharedDotCache(10), 'oxlint'), { recursive: true });
  await writeFile(join(sharedDotCache(10), 'prettier'), '{"v":1}');
  await writeFile(join(sharedDotCache(10), 'oxlint', 'entry'), 'v1');
  const [idle, busy] = await Promise.all([launchOf(10), launchOf(10)]);
  await writeFile(join(busy.dotCacheDir, 'prettier'), '{"v":2}');
  await writeFile(join(busy.dotCacheDir, 'oxlint', 'entry'), 'v2');
  await busy.release();
  await idle.release();
  expect(await readFile(join(sharedDotCache(10), 'prettier'), 'utf8')).toBe('{"v":2}');
  expect(await readFile(join(sharedDotCache(10), 'oxlint', 'entry'), 'utf8')).toBe('v2');
});

test('the .cache is bound inside the worktree only for a writable worktree launch whose .cache is not a file', async () => {
  const cache = await launchOf(11);
  const checkout = join(root, 'checkout');
  await mkdir(checkout);
  const inWorktree = { cwd: checkout, cwdAt: '/work/repo' };
  expect(projectCacheMounts(cache, { ...inWorktree, readOnly: false }).insideProject).toHaveLength(
    2,
  );
  expect(projectCacheMounts(cache, { ...inWorktree, readOnly: true }).insideProject).toEqual([]);
  expect(
    projectCacheMounts(cache, { cwd: checkout, cwdAt: checkout, readOnly: false }).insideProject,
  ).toEqual([]);
  await writeFile(join(checkout, '.cache'), 'a file, not a folder');
  expect(projectCacheMounts(cache, { ...inWorktree, readOnly: false }).insideProject).toEqual([]);
  expect(projectCacheMounts(null, { ...inWorktree, readOnly: false })).toEqual({
    binds: [],
    env: {},
    path: [],
    insideProject: [],
  });
  await cache.release();
});

test("deleting a project removes its general cache and no other project's", async () => {
  const [gone, kept] = await Promise.all([launchOf(12), launchOf(13)]);
  await writeFile(join(gone.dir, 'bun-marker'), 'x');
  await Promise.all([gone.release(), kept.release()]);
  await removeProjectCaches(12);
  await expect(readdir(gone.dir)).rejects.toThrow();
  await expect(readdir(join(root, '.project-cache', '12.launches'))).rejects.toThrow();
  await expect(readdir(sharedDotCache(12))).rejects.toThrow();
  expect(await readdir(kept.dir)).toEqual([]);
  expect(await readdir(sharedDotCache(13))).toEqual([]);
});

test("a publisher's staging entries are not copied into a launch's .cache", async () => {
  await mkdir(join(sharedDotCache(14), '.in-flight.old'), { recursive: true });
  await writeFile(join(sharedDotCache(14), 'prettier'), '{"v":1}');
  await writeFile(join(sharedDotCache(14), '.0f8f7c2e.tmp'), '{"half');
  const launch = await launchOf(14);
  expect(await readdir(launch.dotCacheDir)).toEqual(['prettier']);
  await launch.release();
});

test('a cache that cannot be measured is logged and the launch still starts', async () => {
  const locked = join(root, '.project-cache', '15', 'locked');
  await mkdir(locked, { recursive: true });
  await chmod(locked, 0o000);
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const launch = await launchOf(15);
    expect(logged.mock.calls.some(([line]) => String(line).includes("Trimming project 15's"))).toBe(
      true,
    );
    await launch.release();
  } finally {
    logged.mockRestore();
    await chmod(locked, 0o700);
  }
});

test("High: the shared .cache is outside the agent's /cache, so a launch publishes nothing where an agent can plant a symlink", async () => {
  const launch = await launchOf(16);
  await writeFile(join(launch.dotCacheDir, 'prettier'), '{"v":1}');
  await launch.release();
  expect(await readdir(launch.dir)).toEqual([]);
  expect(await readdir(sharedDotCache(16))).toEqual(['prettier']);
});

test('High: a symlink in a launch .cache is never followed, so a publish cannot copy a file outside it', async () => {
  const secret = join(root, 'hub-secret');
  await writeFile(secret, '{"token":"hub-only"}');
  const launch = await launchOf(17);
  await symlink(secret, join(launch.dotCacheDir, 'prettier'));
  await mkdir(join(launch.dotCacheDir, 'oxlint'));
  await symlink(secret, join(launch.dotCacheDir, 'oxlint', 'entry'));
  await writeFile(join(launch.dotCacheDir, 'oxlint', 'real'), 'kept');
  await launch.release();
  expect(await readdir(sharedDotCache(17))).toEqual(['oxlint']);
  expect(await readdir(join(sharedDotCache(17), 'oxlint'))).toEqual(['real']);
});

class FakeSandbox extends EventEmitter {
  pid: number | undefined = 4242;
  signals: Array<string> = [];
  exitsOnKill = true;

  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    if (this.exitsOnKill) this.emit('exit', null);
    return true;
  }
}

test('High: a launch publishes its .cache only after its sandbox has exited, so a write after the turn ended is whole', async () => {
  const launch = await launchOf(18);
  const sandbox = new FakeSandbox();
  launch.attach(sandbox);
  await writeFile(join(launch.dotCacheDir, 'prettier'), '{"v":1}');
  const released = launch.release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await readdir(sharedDotCache(18))).toEqual([]);
  await writeFile(join(launch.dotCacheDir, 'prettier'), '{"v":2}');
  sandbox.emit('exit', 0);
  await released;
  expect(await readFile(join(sharedDotCache(18), 'prettier'), 'utf8')).toBe('{"v":2}');
  expect(sandbox.signals).toEqual([]);
});

test('a sandbox that outlives the grace is killed, then its .cache is published', async () => {
  const launch = await launchOf(19);
  const sandbox = new FakeSandbox();
  launch.attach(sandbox);
  await writeFile(join(launch.dotCacheDir, 'prettier'), '{"v":1}');
  await launch.release(10);
  expect(sandbox.signals).toEqual(['SIGKILL']);
  expect(await readFile(join(sharedDotCache(19), 'prettier'), 'utf8')).toBe('{"v":1}');
});

test('a sandbox that will not die keeps its launch folder, and the publish follows its exit', async () => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const launch = await launchOf(20);
    const sandbox = new FakeSandbox();
    sandbox.exitsOnKill = false;
    launch.attach(sandbox);
    await writeFile(join(launch.dotCacheDir, 'prettier'), '{"v":1}');
    await launch.release(10);
    expect(await readdir(sharedDotCache(20))).toEqual([]);
    expect(await readdir(launch.dotCacheDir)).toEqual(['prettier']);
    sandbox.emit('exit', 137);
    await launch.release(10);
    expect(await readFile(join(sharedDotCache(20), 'prettier'), 'utf8')).toBe('{"v":1}');
  } finally {
    logged.mockRestore();
  }
});

test('a sandbox that never started does not hold the publish back', async () => {
  const launch = await launchOf(21);
  const sandbox = new FakeSandbox();
  sandbox.pid = undefined;
  launch.attach(sandbox);
  await writeFile(join(launch.dotCacheDir, 'prettier'), '{"v":1}');
  sandbox.emit('error', new Error('spawn failed'));
  await launch.release();
  expect(await readFile(join(sharedDotCache(21), 'prettier'), 'utf8')).toBe('{"v":1}');
});

const backdate = async (path: string): Promise<void> => {
  const longAgo = new Date(Date.now() - 3 * 60 * 60_000);
  await utimes(path, longAgo, longAgo);
};

const plantStale = async (projectId: number, name: string): Promise<string> => {
  await mkdir(sharedDotCache(projectId), { recursive: true });
  const path = join(sharedDotCache(projectId), name);
  await writeFile(path, 'x'.repeat(8192));
  await backdate(path);
  return path;
};

const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

test("High: a project's cache is trimmed only while none of its launches is live, and a launch stays live until its sandbox exited", async () => {
  const staleBeforeFirst = await plantStale(22, 'before-first');
  const first = await launchOf(22);
  const sandbox = new FakeSandbox();
  first.attach(sandbox);
  expect(await exists(staleBeforeFirst)).toBe(false);
  const staleWhileLive = await plantStale(22, 'while-live');
  const second = await launchOf(22);
  expect(await exists(staleWhileLive)).toBe(true);
  await second.release();
  const released = first.release();
  const whileSandboxRuns = await launchOf(22);
  expect(await exists(staleWhileLive)).toBe(true);
  await whileSandboxRuns.release();
  sandbox.emit('exit', 0);
  await released;
  await backdate(staleWhileLive);
  const afterExit = await launchOf(22);
  expect(await exists(staleWhileLive)).toBe(false);
  await afterExit.release();
  const staleOfOtherProject = await plantStale(23, 'other-project');
  await launchOf(23).then(async (other) => other.release());
  expect(await exists(staleOfOtherProject)).toBe(false);
});
