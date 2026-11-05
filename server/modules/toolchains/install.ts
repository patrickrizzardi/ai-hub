import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import * as v from 'valibot';
import type { Archive, ToolchainDefinition } from './definition';
import { ToolchainsError } from './errors';
import { installPath, pinPath, stagingPath, toolchainPath, toolchainsRoot } from './paths';
import { auditAndFreeze, forceRemove } from './tree';
import { discard, vendorFetch, vendorGet } from './vendor';

// cspell:words pycache rustc

/*
 * Installing one version of a toolchain into the cache (docs/toolchains.md, "Installing"), and
 * removing one. The hub runs nothing it installs: a cached toolchain runs only inside the sandbox
 * (running it here would write into the cache, as Python's __pycache__ does), so nothing below
 * executes a downloaded file.
 *
 * An install, in order:
 *  1. The definition names the release's archives and the vendor's sha256 for each; a vendor with
 *     no checksum for one refuses the install before anything is downloaded.
 *  2. A fresh staging folder under <root>/.staging, on the same volume as the installs.
 *  3. Each archive is streamed to a file there while it is hashed; nothing reads it as an archive
 *     until its hash matches the vendor's, and its length the vendor's listed length (where the
 *     vendor lists one) and the answer's own Content-Length. A longer answer is cut off at
 *     MAX_ARCHIVE_BYTES.
 *  4. The image's GNU tar unpacks it (gzip only) into the staging folder's tree, with the flags
 *     below; a non-zero exit refuses the install.
 *  5. tree.ts walks the tree and refuses what an install may not hold, then makes it read-only,
 *     and measures its size on disk.
 *  6. The pin, .install.json, is written into the tree: what was verified, from where, when, and
 *     how much disk the unpacked tree takes.
 *  7. One rename moves the tree to <root>/<name>/<version>, and its root is made read-only.
 * Any failure deletes the staging folder, so a refused install leaves nothing behind, and an
 * interrupted one leaves only a staging folder, which sweepStaging deletes at the next start. A
 * volume that fills up fails it as noDiskSpace, wherever the write that found it was.
 *
 * One install or removal at a time per (name, version) in this process: two callers asking for one
 * install share its download, and a removal waits for an install under way. A second process that
 * installs the same version at once loses the rename and takes the winner's install.
 */

// rustc, the largest archive the catalog downloads, was 141 MB on 2026-11-05
export const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;

const METADATA_TIMEOUT_MS = 30_000;

const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

/*
 * --same-permissions keeps the archive's modes, so the walk sees a setuid, setgid or
 * world-writable bit the archive asked for and refuses it (without it tar would strip them
 * silently and the archive would pass). --keep-old-files makes a member that names an existing file
 * fail the install instead of replacing it: a duplicate member in one archive, or two of a release's
 * archives writing the same file. --delay-directory-restore sets a folder's mode only after its
 * contents are written, so a read-only folder in the archive cannot stop them.
 */
const TAR_FLAGS = [
  '--no-same-owner',
  '--same-permissions',
  '--keep-old-files',
  '--delay-directory-restore',
];

const SHA256 = /^[0-9a-f]{64}$/;

const PinSchema = v.object({
  name: v.string(),
  version: v.string(),
  archives: v.array(v.object({ url: v.string(), sha256: v.string(), bytes: v.number() })),
  installedAt: v.string(),
  // the unpacked tree's size on disk, in bytes, as the walk measured it before the pin was written
  diskBytes: v.number(),
});

/*
 * What an install was verified from, written into it as .install.json: for each archive the address
 * it was downloaded from (redirects not included), the sha256 it matched and its length, and the
 * unpacked tree's size on disk, which the settings page sums without walking the cache. A later
 * look compares these, not the files: the files are read-only, and the pin is the record of what
 * was checked before they were unpacked.
 */
export type Pin = v.InferOutput<typeof PinSchema>;

export interface Installed {
  name: string;
  version: string;
  path: string;
  pin: Pin;
}

export interface Installer {
  // the install, downloaded and verified first when it is not in the cache yet
  install: (definition: ToolchainDefinition, version: string) => Promise<Installed>;
  // the install as the cache holds it, or null when it holds none
  installed: (definition: ToolchainDefinition, version: string) => Installed | null;
  // deletes that version's install, and nothing else; false when there was none
  remove: (definition: ToolchainDefinition, version: string) => Promise<boolean>;
  // the versions the cache holds a folder for, installed or not, in the definition's form
  versions: (definition: ToolchainDefinition) => Array<string>;
  // deletes everything in the staging folder, and answers how many entries it held
  sweepStaging: () => Promise<number>;
}

const checkVersion = (definition: ToolchainDefinition, version: string): void => {
  if (!definition.versionPattern.test(version)) {
    throw new ToolchainsError(
      `"${version}" is not a ${definition.label} version`,
      'invalid',
      'versionInvalid',
    );
  }
};

const unverifiable = (message: string): ToolchainsError =>
  new ToolchainsError(message, 'conflict', 'unverifiable');

const NO_SPACE = /No space left on device/i;

const isNoSpace = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | null)?.code === 'ENOSPC';

// A full volume, said as the owner can act on it.
const noDiskSpace = (label: string): ToolchainsError =>
  new ToolchainsError(
    `The toolchains volume ran out of space while installing ${label}; remove files of versions no project uses, or give the volume more room`,
    'conflict',
    'noDiskSpace',
  );

// The pin in an install's folder, or null when there is no folder; ToolchainsError notHubInstall
// when the folder exists with no pin the hub wrote for this name and version.
const readPin = (path: string, name: string, version: string): Pin | null => {
  if (!existsSync(path)) return null;
  let pin: Pin | null = null;
  try {
    const parsed = v.safeParse(PinSchema, JSON.parse(readFileSync(pinPath(path), 'utf8')));
    if (parsed.success) pin = parsed.output;
  } catch {
    pin = null;
  }
  if (pin?.name !== name || pin.version !== version) {
    throw new ToolchainsError(
      `${path} holds no install the hub verified; remove it before installing ${name} ${version}`,
      'conflict',
      'notHubInstall',
    );
  }
  return pin;
};

// Streams the archive to `file` while hashing it, and throws unless it is exactly what the vendor
// published.
const download = async (
  definition: ToolchainDefinition,
  archive: Archive,
  file: string,
): Promise<number> => {
  const answer = await vendorFetch(definition.label, definition.origins, archive.url, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (answer.status !== 200 || answer.body === null) {
    await discard(answer);
    throw new ToolchainsError(
      `${definition.label}'s vendor answered ${answer.status} for ${archive.url}`,
      answer.status === 404 ? 'notFound' : 'conflict',
      'vendorFailed',
    );
  }
  const declaredHeader = answer.headers.get('content-length');
  const declared = declaredHeader === null ? null : Number(declaredHeader);
  const cap = archive.bytes ?? MAX_ARCHIVE_BYTES;
  if (declared !== null && declared > cap) {
    await discard(answer);
    throw unverifiable(`${archive.url} is ${declared} bytes; ${cap} at most was expected`);
  }
  const hasher = new Bun.CryptoHasher('sha256');
  const sink = await open(file, 'wx', 0o600);
  let bytes = 0;
  try {
    for await (const chunk of answer.body) {
      bytes += chunk.byteLength;
      if (bytes > cap) {
        throw unverifiable(`${archive.url} ran past ${cap} bytes; the download was stopped`);
      }
      hasher.update(chunk);
      await sink.write(chunk);
    }
  } catch (error) {
    await answer.body.cancel().catch(() => undefined);
    if (error instanceof ToolchainsError) throw error;
    if (isNoSpace(error)) throw noDiskSpace(definition.label);
    throw new ToolchainsError(
      `${definition.label}'s download of ${archive.url} failed: ${error instanceof Error ? error.message : String(error)}`,
      'conflict',
      'vendorFailed',
    );
  } finally {
    await sink.close();
  }
  if (declared !== null && bytes !== declared) {
    throw unverifiable(`${archive.url} ended at ${bytes} of the ${declared} bytes it declared`);
  }
  if (archive.bytes !== null && bytes !== archive.bytes) {
    throw unverifiable(
      `${archive.url} is ${bytes} bytes; ${definition.vendor} lists ${archive.bytes}`,
    );
  }
  const sha256 = hasher.digest('hex');
  if (sha256 !== archive.sha256) {
    throw new ToolchainsError(
      `${archive.url} does not match ${definition.vendor}'s checksum (sha256 ${sha256}, expected ${archive.sha256})`,
      'conflict',
      'checksumMismatch',
    );
  }
  return bytes;
};

const unpack = async (
  archive: Archive,
  file: string,
  tree: string,
  label: string,
): Promise<void> => {
  const tar = Bun.spawn(
    [
      'tar',
      '-xzf',
      file,
      '-C',
      tree,
      `--strip-components=${archive.strip}`,
      ...TAR_FLAGS,
      ...(archive.member === null ? [] : ['--', archive.member]),
    ],
    { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' },
  );
  const [exitCode, stderr] = await Promise.all([tar.exited, new Response(tar.stderr).text()]);
  if (exitCode !== 0) {
    if (NO_SPACE.test(stderr)) throw noDiskSpace(label);
    const said = stderr.trim().split('\n').slice(0, 5).join('; ');
    throw new ToolchainsError(
      `${label}'s archive ${archive.url} was refused by tar: ${said}`,
      'conflict',
      'archiveRefused',
    );
  }
  for (const path of archive.drop) await forceRemove(join(tree, path));
};

export const createInstaller = ({ root = toolchainsRoot() }: { root?: string } = {}): Installer => {
  const tails = new Map<string, Promise<unknown>>();
  const installing = new Map<string, Promise<Installed>>();

  // Runs `work` after every earlier piece of work for the same key has finished, however it ended.
  const serial = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const before = tails.get(key) ?? Promise.resolve();
    const run = before.then(work, work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    tails.set(key, tail);
    try {
      return await run;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  };

  const found = (definition: ToolchainDefinition, version: string): Installed | null => {
    const path = installPath(root, definition.name, version);
    const pin = readPin(path, definition.name, version);
    return pin === null ? null : { name: definition.name, version, path, pin };
  };

  const installNow = async (
    definition: ToolchainDefinition,
    version: string,
  ): Promise<Installed> => {
    const existing = found(definition, version);
    if (existing !== null) {
      // a crash between the rename and the chmod below leaves the root writable
      chmodSync(existing.path, 0o555);
      return existing;
    }
    const archives = await definition.release(
      version,
      vendorGet(definition.label, definition.origins, METADATA_TIMEOUT_MS),
    );
    for (const archive of archives) {
      if (!SHA256.test(archive.sha256)) {
        throw unverifiable(`${archive.url} has no sha256 from ${definition.vendor}`);
      }
    }
    mkdirSync(stagingPath(root), { recursive: true, mode: 0o755 });
    const stage = await mkdtemp(join(stagingPath(root), `${definition.name}-${version}-`));
    try {
      const tree = join(stage, 'tree');
      mkdirSync(tree, { mode: 0o755 });
      const pinned: Pin['archives'] = [];
      for (const [index, archive] of archives.entries()) {
        const file = join(stage, `archive-${index}.tar.gz`);
        const bytes = await download(definition, archive, file);
        await unpack(archive, file, tree, definition.label);
        await forceRemove(file);
        pinned.push({ url: archive.url, sha256: archive.sha256, bytes });
      }
      const diskBytes = auditAndFreeze(tree, definition.label);
      const pin: Pin = {
        name: definition.name,
        version,
        archives: pinned,
        installedAt: new Date().toISOString(),
        diskBytes,
      };
      try {
        // 'wx': an archive that brought its own .install.json is refused, never written through
        writeFileSync(pinPath(tree), `${JSON.stringify(pin, null, 2)}\n`, {
          flag: 'wx',
          mode: 0o444,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        throw new ToolchainsError(
          `${definition.label}'s archive holds a .install.json of its own`,
          'conflict',
          'archiveRefused',
        );
      }
      chmodSync(tree, 0o755);
      mkdirSync(toolchainPath(root, definition.name), { recursive: true, mode: 0o755 });
      const path = installPath(root, definition.name, version);
      try {
        renameSync(tree, path);
      } catch (error) {
        // another process put the same install in place first
        const theirs = found(definition, version);
        if (theirs !== null) return theirs;
        throw error;
      }
      chmodSync(path, 0o555);
      return { name: definition.name, version, path, pin };
    } finally {
      await forceRemove(stage);
    }
  };

  return {
    install: async (definition, version) => {
      checkVersion(definition, version);
      const key = `${definition.name} ${version}`;
      const running = installing.get(key);
      if (running !== undefined) return running;
      const started = serial(key, async () =>
        installNow(definition, version).catch((error: unknown) => {
          throw isNoSpace(error) ? noDiskSpace(definition.label) : error;
        }),
      ).finally(() => installing.delete(key));
      installing.set(key, started);
      return started;
    },

    installed: (definition, version) => {
      checkVersion(definition, version);
      return found(definition, version);
    },

    remove: async (definition, version) => {
      checkVersion(definition, version);
      return serial(`${definition.name} ${version}`, async () => {
        const path = installPath(root, definition.name, version);
        if (!existsSync(path)) return false;
        // moved out of its path first, so it is gone at once and a crash midway leaves only a
        // staging folder; moving a folder to another parent needs it writable
        mkdirSync(stagingPath(root), { recursive: true, mode: 0o755 });
        const stage = await mkdtemp(join(stagingPath(root), `remove-${definition.name}-`));
        chmodSync(path, 0o755);
        renameSync(path, join(stage, 'tree'));
        await forceRemove(stage);
        return true;
      });
    },

    versions: (definition) => {
      const folder = toolchainPath(root, definition.name);
      if (!existsSync(folder)) return [];
      return readdirSync(folder).filter((name) => definition.versionPattern.test(name));
    },

    sweepStaging: async () => {
      const staging = stagingPath(root);
      const entries = await readdir(staging).catch(() => []);
      for (const entry of entries) await forceRemove(join(staging, entry));
      return entries.length;
    },
  };
};

let hubInstaller: Installer | null = null;

// The hub's one installer, made on first use, so every caller shares its locks.
export const installer = (): Installer => {
  hubInstaller ??= createInstaller();
  return hubInstaller;
};

/*
 * For the hub's start: deletes whatever installs and removals an earlier run left in the staging
 * folder when it stopped midway. Call it before the first install of the run; an install under way
 * in this process would lose its staging folder.
 */
export const sweepToolchainStaging = async (): Promise<number> => installer().sweepStaging();
