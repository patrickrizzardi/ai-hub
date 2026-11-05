import { isReservedEnvName } from '../../../shared/validation/Secret';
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
 * What a toolchain adds to a launch's environment (launch.ts launchLayout), from the install's
 * path and a cache folder the launch provides for this toolchain alone (kept for the project or
 * per launch; the definition does not care). `env` holds the variables to set, none of which may be
 * one the hub's confinement owns (mayLaunchSet below), and `path` the folders, absolute, that go on
 * PATH after every install's own binDirs: the bin folders of what the agent installs into the cache
 * (`go install`, `cargo install`, `npm install -g`).
 */
export interface ToolchainEnvironment {
  env: Record<string, string>;
  path: Array<string>;
}

/*
 * A program that gets a versioned name in a launch whose project picks more than one version of its
 * toolchain: `<name>-<version>` (node-22.11.0) runs that version's program, while the plain name
 * runs the newest version picked. `path` is the program in the install, relative to it.
 */
export interface VersionedProgram {
  name: string;
  path: string;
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
  // the main programs, which get a versioned name when a project picks several versions
  versionedPrograms: ReadonlyArray<VersionedProgram>;
  environment: (paths: { install: string; cache: string }) => ToolchainEnvironment;
  // what the cache folder holds, as the agent is told it (prompt.ts)
  cacheHolds: string;
  // anything else the agent should know about running it, one or two sentences
  launchNote: string;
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
 * Whether a definition may set the variable in a launch's environment. A launch's variables reach
 * bwrap and the CLI as well as the agent's commands (claude/confine.ts), so a definition may set
 * none that the hub or the sandbox owns: shared/validation/Secret.ts isReservedEnvName, whose list
 * holds HOME, TMPDIR, PATH (built by the launch), the proxy variables (the relay's), the loader's
 * and the CLI's. The one name let through is NODE_USE_ENV_PROXY, of the reserved NODE_ family: it
 * loads no code, and only makes Node's own fetch use the proxy the relay names, which Node needs
 * inside the sandbox (.claude/spikes/toolchains-findings.md §5). The registry refuses a definition
 * that sets any other at the hub's start, and the launch drops one, should one get past it.
 */
const LET_THROUGH: ReadonlySet<string> = new Set(['NODE_USE_ENV_PROXY']);

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const mayLaunchSet = (name: string): boolean =>
  VARIABLE_NAME.test(name) && (LET_THROUGH.has(name) || !isReservedEnvName(name));
