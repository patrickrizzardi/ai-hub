import { join } from 'node:path';
import { ToolchainsError } from './errors';
import type { VendorGet } from './vendor';

/*
 * What a toolchain is to the hub (docs/toolchains.md, "The catalog"): a program an agent runs,
 * downloaded from its vendor's official release, verified against the vendor's checksum, unpacked
 * into the cache and bound read-only into the sandbox. Unlike a service there is nothing to start or
 * provision. One definition per toolchain, in definitions/, listed once in registry.ts; everything
 * that differs between Node, Go, Rust and Python lives in the definition, so the installer
 * (install.ts) and the version lookup (versions.ts) never name a toolchain. Linux x86_64 with glibc
 * is the only platform: the hub's image.
 *
 * Each definition file exports a factory that takes its vendor's base addresses, and the catalog's
 * definition made from the real ones; a test makes one pointed at a fake vendor on 127.0.0.1.
 */

/*
 * Where a version is looked up (versions.ts): the address that answers for it, and how to read the
 * answer. Versions whose `url` is the same share one answer, so one call can serve many (every Go
 * or Node version from one list, every Python version of one release tag).
 *  - method GET: a 200's body is JSON, and `listed` names every version in it the catalog could
 *    install (linux x86_64 only); a 404 means the address lists none
 *  - method HEAD: a 200 means the version exists, a 404 that it does not; there is no body
 */
export interface VersionSource {
  url: (version: string) => string;
  method: 'GET' | 'HEAD';
  listed: (body: unknown) => Iterable<string>;
}

/*
 * One archive of a release, as the vendor publishes it.
 *  - url: on one of the definition's origins
 *  - sha256: the vendor's checksum for exactly this file, 64 lowercase hex digits
 *  - bytes: the vendor's listed length, when it lists one; a download of any other length is
 *    refused
 *  - strip: the leading path components tar drops from every member (the archive's top folder)
 *  - member: the one folder of the archive to unpack, as it is named in the archive, or null for
 *    all of it (a Rust component unpacks only its component folder, leaving out its install.sh)
 *  - drop: paths, relative to the install, deleted once this archive is unpacked (a Rust
 *    component's manifest.in, which every component has, so the next would collide with it)
 */
export interface Archive {
  url: string;
  sha256: string;
  bytes: number | null;
  strip: number;
  member: string | null;
  drop: ReadonlyArray<string>;
}

/*
 * What a toolchain adds to a launch's environment (launchEnvironment below), from the install's
 * path and a cache folder the caller provides for this toolchain alone (persistent across a
 * project's sessions or not; the definition does not care). `env` holds the variables to set, and
 * `path` the folders, absolute, that go on PATH after the install's own binDirs: the bin folders
 * of what the agent installs into the cache (`go install`, `cargo install`, `npm install -g`).
 */
export interface ToolchainEnvironment {
  env: Record<string, string>;
  path: Array<string>;
}

export interface ToolchainDefinition {
  // the catalog key and the folder under the cache root: lowercase, no spaces
  name: string;
  label: string;
  // who builds what the hub downloads, as the owner reads it
  vendor: string;
  // every origin (scheme, host and port) the hub may reach for this toolchain, redirect targets
  // included; any other is refused (vendor.ts). HTTPS only in the catalog (registry.ts)
  origins: ReadonlyArray<string>;
  // a version in its one canonical form, which is also its folder name; the definition documents
  // the form beside it
  versionPattern: RegExp;
  versionSource: VersionSource;
  // the archives that make up one version, each with the vendor's checksum for it. Throws
  // ToolchainsError unverifiable when the vendor publishes no checksum for an archive
  release: (version: string, get: VendorGet) => Promise<ReadonlyArray<Archive>>;
  // the install's folders that go first on PATH, relative to the install
  binDirs: ReadonlyArray<string>;
  environment: (paths: { install: string; cache: string }) => ToolchainEnvironment;
}

const SHA256 = /^[0-9a-f]{64}$/;

/*
 * The checksum for `file` in a sums file of `<64 hex>  <name>` lines, the form Node's
 * SHASUMS256.txt, Rust's `.sha256` and python-build-standalone's SHA256SUMS all use (a `*` before
 * the name marks binary mode and is ignored). Throws ToolchainsError unverifiable when no line
 * names the file, or the line's hash is not 64 hex digits: an archive with no checksum is never
 * installed.
 */
export const checksumIn = (sums: string, file: string, where: string): string => {
  for (const line of sums.split('\n')) {
    const [hash, name] = line.trim().split(/\s+/);
    if (name?.replace(/^\*/, '') !== file || hash === undefined) continue;
    const lower = hash.toLowerCase();
    if (SHA256.test(lower)) return lower;
  }
  throw new ToolchainsError(
    `${where} publishes no sha256 for ${file}, so it cannot be verified`,
    'conflict',
    'unverifiable',
  );
};

// A JSON value as an object's fields, or null for anything else.
export const fieldsOf = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/*
 * A launch's PATH entries and variables for one toolchain: its install's binDirs first, then the
 * cache's bin folders, so the toolchain's own `node` or `python3` is the one found before anything
 * the agent installed. The caller puts these ahead of the image's PATH, whose
 * /usr/local/bun-node-fallback-bin would otherwise answer for `node`.
 */
export const launchEnvironment = (
  definition: ToolchainDefinition,
  paths: { install: string; cache: string },
): ToolchainEnvironment => {
  const own = definition.environment(paths);
  return {
    env: own.env,
    path: [...definition.binDirs.map((dir) => join(paths.install, dir)), ...own.path],
  };
};
