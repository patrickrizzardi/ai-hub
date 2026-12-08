import { lstatSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  projectDotCachePath,
  projectGeneralCachePath,
  projectLaunchesPath,
  toolchainsRoot,
} from '../toolchains/paths';
import { SANDBOX_CACHE, SANDBOX_EXIT_GRACE_MS, XDG_CACHE_UNIT } from './projectCacheConfig';
import { evictProjectCache } from './projectCacheEvict';
import { holdProjectCache } from './projectCacheUse';
import { removeTree } from './removeTree';
import { dropDotCache, publishDotCache, seedDotCache } from './worktreeDotCache';
import type { SeededWrites } from './worktreeDotCache';

export interface SandboxProcess {
  pid?: number | undefined;
  once: (event: 'exit' | 'error', listener: () => void) => unknown;
  kill: (signal: NodeJS.Signals) => boolean;
}

export interface ProjectCacheLaunch {
  dir: string;
  dotCacheDir: string;
  attach: (sandbox: SandboxProcess) => void;
  release: (exitGraceMs?: number) => Promise<void>;
}

const exitedWithin = async (exited: Promise<unknown>, graceMs: number): Promise<boolean> => {
  const timeout = new AbortController();
  const timedOut = new Promise<false>((resolve) => {
    const timer = setTimeout(() => {
      resolve(false);
    }, graceMs);
    timeout.signal.addEventListener('abort', () => {
      clearTimeout(timer);
    });
  });
  try {
    return await Promise.race([exited.then(() => true), timedOut]);
  } finally {
    timeout.abort();
  }
};

const liveLaunchDirs = new Set<string>();

const sweepStaleLaunches = async (launchesDir: string): Promise<void> => {
  const names = await readdir(launchesDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const name of names) {
    const stale = join(launchesDir, name);
    if (!liveLaunchDirs.has(stale)) await removeTree(stale);
  }
};

const keepingHouse = async (what: string, work: () => Promise<unknown>): Promise<void> => {
  try {
    await work();
  } catch (error) {
    console.error(`${what} failed; the launch goes on`, error);
  }
};

export interface ProjectCacheLayout {
  binds: Array<{ path: string; readOnly: boolean; at?: string }>;
  env: Record<string, string>;
  path: Array<string>;
}

export const prepareProjectCache = async ({
  projectId,
  writable,
}: {
  projectId: number | null;
  writable: boolean;
}): Promise<ProjectCacheLaunch | null> => {
  if (projectId === null || !writable) return null;
  const dir = projectGeneralCachePath(toolchainsRoot(), projectId);
  const sharedDotCache = projectDotCachePath(toolchainsRoot(), projectId);
  const launchesDir = projectLaunchesPath(toolchainsRoot(), projectId);
  const dotCacheDir = join(launchesDir, crypto.randomUUID());
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await mkdir(sharedDotCache, { recursive: true, mode: 0o700 });
  await keepingHouse(`Sweeping project ${projectId}'s stale launch folders`, async () =>
    sweepStaleLaunches(launchesDir),
  );
  const releaseUse = await holdProjectCache(dir, async () =>
    keepingHouse(`Trimming project ${projectId}'s cache`, async () =>
      evictProjectCache(projectId, [dir, sharedDotCache]),
    ),
  );
  liveLaunchDirs.add(dotCacheDir);
  let seeded: SeededWrites = new Map();
  try {
    seeded = await seedDotCache(sharedDotCache, dotCacheDir);
  } catch (error) {
    liveLaunchDirs.delete(dotCacheDir);
    releaseUse();
    await dropDotCache(dotCacheDir);
    throw error;
  }
  const sandboxes: Array<SandboxProcess> = [];
  const gone: Array<Promise<void>> = [];
  const attach = (sandbox: SandboxProcess): void => {
    sandboxes.push(sandbox);
    gone.push(
      new Promise<void>((resolve) => {
        sandbox.once('exit', resolve);
        sandbox.once('error', () => {
          if (sandbox.pid === undefined) resolve();
        });
      }),
    );
  };
  const finish = async (): Promise<void> => {
    try {
      await publishDotCache(dotCacheDir, sharedDotCache, seeded);
    } catch (error) {
      console.error(`Publishing project ${projectId}'s worktree .cache failed`, error);
    } finally {
      liveLaunchDirs.delete(dotCacheDir);
      releaseUse();
      await dropDotCache(dotCacheDir);
    }
  };
  let finishing: Promise<void> | null = null;
  const release = async (exitGraceMs = SANDBOX_EXIT_GRACE_MS): Promise<void> => {
    const exited = Promise.all(gone);
    finishing ??= exited.then(finish).catch((error: unknown) => {
      console.error(`Removing project ${projectId}'s launch folder failed`, error);
    });
    if (!(await exitedWithin(exited, exitGraceMs))) {
      for (const sandbox of sandboxes) sandbox.kill('SIGKILL');
      if (!(await exitedWithin(exited, exitGraceMs))) {
        console.error(
          `A sandbox of project ${projectId} has not exited; its .cache is published when it does`,
        );
        return;
      }
    }
    await finishing;
  };
  return { dir, dotCacheDir, attach, release };
};

export const projectCacheLayout = (cache: ProjectCacheLaunch): ProjectCacheLayout => ({
  binds: [{ path: cache.dir, readOnly: false, at: SANDBOX_CACHE }],
  env: {
    XDG_CACHE_HOME: join(SANDBOX_CACHE, XDG_CACHE_UNIT),
    BUN_INSTALL_CACHE_DIR: join(SANDBOX_CACHE, 'bun'),
    npm_config_cache: join(SANDBOX_CACHE, 'npm'),
    ELAN_HOME: join(SANDBOX_CACHE, 'elan'),
  },
  path: [join(SANDBOX_CACHE, 'elan', 'bin')],
});

export const worktreeDotCacheBinds = (
  cache: ProjectCacheLaunch,
  cwd: string,
  cwdAt: string,
): Array<{ path: string; readOnly: boolean; at: string }> => {
  const existing = lstatSync(join(cwd, '.cache'), { throwIfNoEntry: false });
  if (existing !== undefined && !existing.isDirectory()) return [];
  return [cwdAt, cwd].map((root) => ({
    path: cache.dotCacheDir,
    readOnly: false,
    at: join(root, '.cache'),
  }));
};

export interface ProjectCacheMounts extends ProjectCacheLayout {
  insideProject: Array<{ path: string; readOnly: boolean; at: string }>;
}

export const projectCacheMounts = (
  cache: ProjectCacheLaunch | null,
  { cwd, cwdAt, readOnly }: { cwd: string; cwdAt: string; readOnly: boolean },
): ProjectCacheMounts => {
  if (cache === null) return { binds: [], env: {}, path: [], insideProject: [] };
  const insideProject = readOnly || cwdAt === cwd ? [] : worktreeDotCacheBinds(cache, cwd, cwdAt);
  return { ...projectCacheLayout(cache), insideProject };
};
