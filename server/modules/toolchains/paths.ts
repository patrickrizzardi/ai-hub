import { dirname, join, resolve } from 'node:path';

/*
 * Where toolchains live on disk, the one place the layout is written down (docs/toolchains.md,
 * "Layout"). TOOLCHAINS_ROOT (default /toolchains, the toolchains_data volume in compose.yml) holds:
 *
 *   <root>/<name>/<version>/            one install, read-only once it is in place
 *   <root>/<name>/<version>/.install.json   what the hub verified it from (install.ts Pin)
 *   <root>/.staging/                    downloads and unpacks under way, and removals
 *   <root>/.cache/<projectId>/<name>/   one project's cache for one toolchain, written by that
 *                                       project's writable launches (launch.ts)
 *
 * The layout is a contract: the sandbox binds an install at this same path, and what a build
 * records (a Python venv's interpreter link, an absolute path in a build cache) points into it, so
 * an install never moves while a project uses it. Staging is on the same volume, so the move of a
 * finished install into place is one atomic rename and a half-finished one is never at its path.
 *
 * A name or a version becomes one path segment only after it passes SEGMENT here, whatever its
 * definition's own grammar says, so neither can be `.`, `..` or hold a slash, and a project id only
 * as a positive whole number.
 */

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$/;

export const STAGING_DIR = '.staging';

export const PIN_FILE = '.install.json';

export const CACHE_DIR = '.cache';

export const PROJECT_CACHE_DIR = '.project-cache';

// Read on every call, so a test or a second stack can point it elsewhere. Refuses the filesystem
// root.
export const toolchainsRoot = (): string => {
  const root = resolve(Bun.env['TOOLCHAINS_ROOT'] ?? '/toolchains');
  if (dirname(root) === root) throw new Error('TOOLCHAINS_ROOT must not be the filesystem root');
  return root;
};

const segment = (value: string, what: string): string => {
  if (!SEGMENT.test(value)) throw new Error(`A toolchain ${what} cannot be "${value}" in a path`);
  return value;
};

export const stagingPath = (root: string): string => join(root, STAGING_DIR);

export const toolchainPath = (root: string, name: string): string =>
  join(root, segment(name, 'name'));

export const installPath = (root: string, name: string, version: string): string =>
  join(toolchainPath(root, name), segment(version, 'version'));

export const pinPath = (install: string): string => join(install, PIN_FILE);

export const cachesPath = (root: string): string => join(root, CACHE_DIR);

export const projectCachesPath = (root: string, projectId: number): string => {
  if (!Number.isSafeInteger(projectId) || projectId <= 0) {
    throw new Error(`A project id cannot be "${projectId}" in a path`);
  }
  return join(cachesPath(root), String(projectId));
};

export const projectCachePath = (root: string, projectId: number, name: string): string =>
  join(projectCachesPath(root, projectId), segment(name, 'name'));

export const projectGeneralCachePath = (root: string, projectId: number): string => {
  if (!Number.isSafeInteger(projectId) || projectId <= 0) {
    throw new Error(`A project id cannot be "${projectId}" in a path`);
  }
  return join(root, PROJECT_CACHE_DIR, String(projectId));
};

export const projectLaunchesPath = (root: string, projectId: number): string =>
  `${projectGeneralCachePath(root, projectId)}.launches`;

export const projectDotCachePath = (root: string, projectId: number): string =>
  `${projectGeneralCachePath(root, projectId)}.dot-cache`;
