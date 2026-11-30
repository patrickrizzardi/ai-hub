import { isAbsolute, normalize } from 'node:path';

// cspell:words unsquashfs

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
  // for a definition that installs only versions it pins itself (Blender's and Inkscape's rows):
  // whether it carries the version. Any other is `notFound` without asking the vendor, since the
  // vendor may well list it and the install would still refuse it. Leave it out when the vendor's
  // own answer decides.
  carried?: (version: string) => boolean;
}

/*
 * Whether `path` stays inside the folder it is relative to: not absolute, and not climbing out
 * through `..`. The root itself (`''`, `.`) is inside; a caller that needs a path below the root
 * says so itself. The one lexical check every path a definition names goes through (registry.ts for
 * the bin folders, programs, files and aliases; install.ts for each archive's `into` and `drop`).
 */
export const staysInside = (path: string): boolean => {
  const normal = normalize(path);
  return !isAbsolute(path) && normal !== '..' && !normal.startsWith('../');
};

// Inside the folder and below it: a file or link the definition makes, never the root itself.
export const staysBelowRoot = (path: string): boolean =>
  staysInside(path) && normalize(path) !== '.';

/*
 * The row a definition that pins its own versions holds for `version` (Blender's, Inkscape's), or
 * ToolchainsError versionNotFound naming the versions it does carry.
 */
export const pinnedRow = <Row>(
  rows: Readonly<Record<string, Row>>,
  label: string,
  version: string,
): Row => {
  const row = rows[version];
  if (row === undefined) {
    throw new ToolchainsError(
      `The hub carries no ${label} ${version}: it installs only versions whose checksum it has pinned (${Object.keys(rows).join(', ')})`,
      'notFound',
      'versionNotFound',
    );
  }
  return row;
};

/*
 * A digest a download must have: `hex` is the lowercase hex of the `algorithm`'s digest (64 digits
 * for sha256, 128 for sha512). sha256 is what Node, Go, Rust and Python publish; npm's registry
 * publishes sha512 (dist.integrity); a vendor that publishes neither is verified against a digest
 * the definition pins itself.
 */
export type ChecksumAlgorithm = 'sha256' | 'sha512';

export interface Checksum {
  algorithm: ChecksumAlgorithm;
  hex: string;
}

export const HEX_DIGITS: Record<ChecksumAlgorithm, number> = { sha256: 64, sha512: 128 };

export const sha256 = (hex: string): Checksum => ({ algorithm: 'sha256', hex });

/*
 * One archive of a release, as the vendor publishes it.
 *  - url: on one of the definition's origins
 *  - checksum: the digest of exactly this file, from the vendor or pinned by the definition
 *  - bytes: the listed length, when there is one; a download of any other length is refused
 *  - mirrors: other addresses that serve the same file, tried in order when `url` does not answer
 *    200 (or does not answer at all). They are on the definition's origins like `url`, and
 *    nothing about the checksum changes: the digest is the file's, whoever serves it, which is what
 *    makes a volunteer mirror safe to list (Blender's)
 *  - kind: how it is packed. 'tar.gz' and 'tar.xz' are unpacked by the image's GNU tar, the hub
 *    decompressing the gzip itself and the image's `xz` the xz; 'zip' by the hub's own reader
 *    (zip.ts), which stores and deflates only and refuses symlinks, a path outside the folder,
 *    and any size or CRC the entry's header does not tell the truth about; 'appimage' is a type-2
 *    AppImage, of which only the squashfs behind the ELF runtime is unpacked (appimage.ts), by the
 *    image's `unsquashfs`, and the runtime is never run. An appimage has no leading folder to strip
 *    and unpacks whole: strip 0 and no member
 *  - strip: the leading path components dropped from every member (the archive's top folder)
 *  - member: the one folder of the archive to unpack, as it is named in the archive, or null for
 *    all of it (a Rust component unpacks only its component folder, leaving out its install.sh)
 *  - into: the folder of the install, relative to it, the archive's files go in ('' for the
 *    install's root); made for this archive, so it must not exist yet
 *  - drop: paths, relative to the install, deleted once this archive is unpacked (a Rust
 *    component's manifest.in, which every component has, so the next would collide with it). A
 *    symlink named here is exempt from the tree check's refusal of an absolute link, since it is
 *    deleted before anything reads it (Inkscape's two dangling links into its builder's /etc and
 *    /lib)
 */
export type ArchiveKind = 'tar.gz' | 'tar.xz' | 'zip' | 'appimage';

export interface Archive {
  url: string;
  mirrors?: ReadonlyArray<string>;
  checksum: Checksum;
  bytes: number | null;
  kind: ArchiveKind;
  strip: number;
  member: string | null;
  into: string;
  drop: ReadonlyArray<string>;
}

/*
 * A file the hub writes into the install itself, from the definition's own text: a launcher script,
 * a configuration file. Written before any archive is unpacked, so an archive that brings the same
 * path refuses the install (tree.ts mergeInto). `path` is relative to the install; `executable`
 * gives it mode 0755, else 0644.
 */
export interface InstallFile {
  path: string;
  content: string;
  executable: boolean;
}

/*
 * A program name the hub makes in the install, a symlink at `path` to `target` (both relative to the
 * install, the link written relative to its own folder, so the install can be mounted anywhere):
 * for a vendor whose program is not a file of that name. Inkscape's AppImage runs as `AppRun`, which
 * reads the program it was asked for from the name it was started by, so `bin/inkscape` linking to
 * `AppRun` is what makes `inkscape` run Inkscape. Made before any archive, like an install file:
 * an archive that brings the same path refuses the install.
 */
export interface ProgramAlias {
  path: string;
  target: string;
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
  // the archives that make up one version, each with the checksum it must have. Throws
  // ToolchainsError unverifiable when the vendor publishes no checksum for an archive
  release: (version: string, get: VendorGet) => Promise<ReadonlyArray<Archive>>;
  // files a current install of this definition holds, relative to the install, that an install made
  // before the definition carried one more archive lacks. An install missing one gets the archives
  // its pin does not list added in place at its next install request, which every launch makes; a
  // definition whose archives never grew leaves it out
  requires?: ReadonlyArray<string>;
  // the files the hub writes into the install beside the archives' (a launcher, a configuration
  // file); a definition with none leaves it out
  // (`install` is where the install will be mounted, which a file may need to name)
  files?: (version: string, install: string) => ReadonlyArray<InstallFile>;
  // the program names the hub makes beside them (Inkscape's `inkscape`, a link to its AppRun); a
  // definition with none leaves it out
  aliases?: ReadonlyArray<ProgramAlias>;
  // the install's folders that go first on PATH, relative to the install
  binDirs: ReadonlyArray<string>;
  // the main programs, which get a versioned name when a project picks several versions
  versionedPrograms: ReadonlyArray<VersionedProgram>;
  environment: (paths: { install: string; cache: string }) => ToolchainEnvironment;
  // what the cache folder holds, as the agent is told it (prompt.ts); null for a toolchain that
  // keeps nothing there, which is then not mentioned
  cacheHolds: string | null;
  // anything else the agent should know about running it, one or two sentences
  launchNote: string;
}

/*
 * Throws ToolchainsError invalid / versionInvalid when the version is not in the definition's
 * `versionPattern` form. The one check every route a version enters by runs (settings.ts, the
 * installer, the version lookup), so the answer is the same whichever it came in by.
 */
export const assertVersionForm = (definition: ToolchainDefinition, version: string): void => {
  if (!definition.versionPattern.test(version)) {
    throw new ToolchainsError(
      `"${version}" is not a ${definition.label} version`,
      'invalid',
      'versionInvalid',
    );
  }
};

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
