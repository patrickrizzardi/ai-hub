import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, open, readdir } from 'node:fs/promises';
import { dirname, join, normalize, relative } from 'node:path';
import * as v from 'valibot';
import { HEX_DIGITS, staysBelowRoot, staysInside } from './definition';
import type { Archive, InstallFile, ProgramAlias, ToolchainDefinition } from './definition';
import { noDiskSpace, ToolchainsError } from './errors';
import { installPath, pinPath, stagingPath, toolchainPath, toolchainsRoot } from './paths';
import { checkTree, forceRemove, freezeTree, mergeInto, STRICT_TREE } from './tree';
import { UNPACK_LIMITS, UNPACKERS } from './unpack';
import type { UnpackLimits } from './unpack';
import { discard, vendorFetch, vendorGet } from './vendor';

// cspell:words pycache rustc sccache unsquashfs clippy rustfmt

/*
 * Installing one version of a toolchain into the cache (docs/toolchains.md, "Installing"), and
 * removing one. The hub runs nothing it installs: a cached toolchain runs only inside the sandbox
 * (running it here would write into the cache, as Python's __pycache__ does), so nothing below
 * executes a downloaded file.
 *
 * An install, in order:
 *  1. The definition names the release's archives and the digest (sha256 or sha512) each must
 *     have; a vendor with no checksum for one refuses the install before anything is downloaded.
 *  2. A fresh staging folder under <root>/.staging, on the same volume as the installs, and in its
 *     tree the files and program aliases the definition makes itself (a launcher, a configuration
 *     file, Inkscape's `inkscape` link to its AppRun).
 *  3. Each archive is streamed to a file there while it is hashed, from its url or, when that does
 *     not answer 200, the first of its mirrors that does; nothing reads it as an archive until its
 *     hash matches, and its length the listed length (where there is one) and the answer's own
 *     Content-Length. A longer answer is cut off at MAX_ARCHIVE_BYTES.
 *  4. A .tar.gz is unpacked by the image's GNU tar (the gzip decompressed here), a .tar.xz by the
 *     same tar behind the image's `xz -dc`, a .zip by the hub's own reader (zip.ts), and an
 *     AppImage by the image's `unsquashfs` at the squashfs behind its ELF runtime, which is never
 *     run (appimage.ts); each into a fresh, empty folder of its own, with the flags below for tar.
 *     A non-zero exit, a run past UNPACK_LIMITS' time, or more unpacked bytes than its cap allows
 *     refuses the install.
 *  5. tree.ts checks that folder alone and refuses what an install may not hold; then the archive's
 *     drop paths are deleted and the folder is merged into the staging folder's tree, which
 *     refuses a path an earlier archive (or a file the definition wrote) already brought. A link
 *     one archive brings therefore never has another archive written through it (tree.ts says why
 *     tar alone does not ensure that).
 *  6. Once every archive is in, the whole tree is checked again, then made read-only, and its size
 *     on disk measured.
 *  7. The pin, .install.json, is written into the tree: what was verified, from where, when, and
 *     how much disk the unpacked tree takes.
 *  8. One rename moves the tree to <root>/<name>/<version>, and its root is made read-only.
 * Any failure deletes the staging folder, so a refused install leaves nothing behind, and an
 * interrupted one leaves only a staging folder, which sweepStaging deletes at the next start. A
 * volume that fills up fails it as noDiskSpace, wherever the write that found it was.
 *
 * An install made before its definition carried more archives (Rust's sccache, clippy, rustfmt) is completed, not
 * replaced, at the next install request, which every launch makes: when it lacks a file the
 * definition's `requires` names, the archives its pin does not list are downloaded, verified and
 * unpacked like any other (all of them before the first is merged), merged into the install in place,
 * and the pin rewritten with them. A
 * running session that mounts the install keeps every file it had. When that fails, the install
 * as it was is answered (and the failure logged), so a vendor that is down never takes away a
 * toolchain that works; the next launch tries again.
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
 * An archive as the pin records it. A pin written before sha512 archives existed has `sha256`
 * where this has `algorithm` and `digest`; it is read as the same thing, so installs already in the
 * cache stay installed.
 */
const PinArchiveSchema = v.union([
  v.object({
    url: v.string(),
    algorithm: v.picklist(['sha256', 'sha512']),
    digest: v.string(),
    bytes: v.number(),
  }),
  v.pipe(
    v.object({ url: v.string(), sha256: v.string(), bytes: v.number() }),
    v.transform(({ url, sha256, bytes }) => ({
      url,
      algorithm: 'sha256' as const,
      digest: sha256,
      bytes,
    })),
  ),
]);

const PinSchema = v.object({
  name: v.string(),
  version: v.string(),
  archives: v.array(PinArchiveSchema),
  installedAt: v.string(),
  // the unpacked tree's size on disk, in bytes, as the walk measured it before the pin was written
  diskBytes: v.number(),
});

/*
 * What an install was verified from, written into it as .install.json: for each archive the address
 * it was downloaded from (redirects not included), the digest it matched and its length, and the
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

const isNoSpace = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | null)?.code === 'ENOSPC';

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

/*
 * The first of the archive's addresses (its url, then its mirrors in order) that answers 200 with a
 * body, with the address it was. A mirror is tried when an address does not answer at all, answers
 * another status, or sends the hub off the definition's origins; when none serves it, the first
 * address's failure is the one thrown, since that is the vendor's own. Nothing is read from the
 * body here, and a failure after the answer has started is not retried on another address: the
 * digest check below does not care which address served the file, only what it served.
 */
const firstAnswer = async (
  definition: ToolchainDefinition,
  archive: Archive,
): Promise<{ answer: Response; body: ReadableStream<Uint8Array>; url: string }> => {
  let first: ToolchainsError | null = null;
  for (const url of [archive.url, ...(archive.mirrors ?? [])]) {
    try {
      const answer = await vendorFetch(definition.label, definition.origins, url, {
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (answer.status === 200 && answer.body !== null) return { answer, body: answer.body, url };
      await discard(answer);
      first ??= new ToolchainsError(
        `${definition.label}'s vendor answered ${answer.status} for ${url}`,
        answer.status === 404 ? 'notFound' : 'conflict',
        'vendorFailed',
      );
    } catch (error) {
      if (!(error instanceof ToolchainsError)) throw error;
      first ??= error;
    }
  }
  throw first ?? new Error('an archive with no address');
};

// Streams the archive to `file` while hashing it, and throws unless it is exactly what the vendor
// published. Answers its length and the address it came from.
const download = async (
  definition: ToolchainDefinition,
  archive: Archive,
  file: string,
): Promise<{ bytes: number; url: string }> => {
  const { answer, body, url } = await firstAnswer(definition, archive);
  const declaredHeader = answer.headers.get('content-length');
  const declared = declaredHeader === null ? null : Number(declaredHeader);
  const cap = archive.bytes ?? MAX_ARCHIVE_BYTES;
  if (declared !== null && declared > cap) {
    await discard(answer);
    throw unverifiable(`${url} is ${declared} bytes; ${cap} at most was expected`);
  }
  const { algorithm, hex } = archive.checksum;
  const hasher = new Bun.CryptoHasher(algorithm);
  const sink = await open(file, 'wx', 0o600);
  let bytes = 0;
  try {
    for await (const chunk of body) {
      bytes += chunk.byteLength;
      if (bytes > cap) {
        throw unverifiable(`${url} ran past ${cap} bytes; the download was stopped`);
      }
      hasher.update(chunk);
      await sink.write(chunk);
    }
  } catch (error) {
    await body.cancel().catch(() => undefined);
    if (error instanceof ToolchainsError) throw error;
    if (isNoSpace(error)) throw noDiskSpace(definition.label);
    throw new ToolchainsError(
      `${definition.label}'s download of ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
      'conflict',
      'vendorFailed',
    );
  } finally {
    await sink.close();
  }
  if (declared !== null && bytes !== declared) {
    throw unverifiable(`${url} ended at ${bytes} of the ${declared} bytes it declared`);
  }
  if (archive.bytes !== null && bytes !== archive.bytes) {
    throw unverifiable(`${url} is ${bytes} bytes; ${definition.vendor} lists ${archive.bytes}`);
  }
  const digest = hasher.digest('hex');
  if (digest !== hex) {
    throw new ToolchainsError(
      `${url} does not match ${definition.vendor}'s checksum (${algorithm} ${digest}, expected ${hex})`,
      'conflict',
      'checksumMismatch',
    );
  }
  return { bytes, url };
};

/*
 * Downloads one archive of a release (number `index`) into the staging folder `stage`, unpacks it
 * into an empty folder of its own there, so nothing an earlier archive left can steer where tar
 * writes, checks that folder alone and deletes its drop paths. Answers that folder and what the pin
 * records of it; nothing is merged, so a failure here leaves the install untouched.
 */
const prepareArchive = async ({
  definition,
  archive,
  index,
  stage,
  limits,
}: {
  definition: ToolchainDefinition;
  archive: Archive;
  index: number;
  stage: string;
  limits: UnpackLimits;
}): Promise<{ part: string; pinned: Pin['archives'][number] }> => {
  const file = join(stage, `archive-${index}.${archive.kind}`);
  const { bytes, url } = await download(definition, archive, file);
  // from here on the archive is the address that served it, which is the one a refusal names
  const served: Archive = { ...archive, url };
  const part = join(stage, `part-${index}`);
  // the archive's files go in `into` of its own folder, so an archive can only ever land in the
  // folder the definition named, and merges with the others like any other
  const folder = join(part, archive.into);
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  const unpackInto = UNPACKERS[archive.kind];
  await unpackInto({ archive: served, file, bytes, into: folder, label: definition.label, limits });
  await forceRemove(file);
  // checked before the drop paths are deleted, so deleting one cannot follow a link out; a symlink
  // the definition drops is not judged, since it is deleted before anything reads it
  checkTree(part, definition.label, {
    hardLinks: archive.kind === 'appimage',
    dropped: new Set(archive.drop.map((path) => normalize(path))),
  });
  for (const path of archive.drop) await forceRemove(join(part, path));
  return {
    part,
    pinned: {
      url,
      algorithm: archive.checksum.algorithm,
      digest: archive.checksum.hex,
      bytes,
    },
  };
};

// prepareArchive, then the merge of its folder into `tree`. Answers what the pin records of it.
const addArchive = async ({
  tree,
  ...preparing
}: Parameters<typeof prepareArchive>[0] & { tree: string }): Promise<Pin['archives'][number]> => {
  const { part, pinned } = await prepareArchive(preparing);
  mergeInto(part, tree, preparing.definition.label);
  await forceRemove(part);
  return pinned;
};

/*
 * A path a definition names below the install's root: inside it, and not the root itself. A path
 * that is not is a mistake in the definition, not in a download, so it throws a plain Error (the
 * install fails as `installFailed`, details in the hub's log).
 */
const belowRoot = (what: string, path: string): string => {
  if (!staysBelowRoot(path)) {
    throw new Error(`The definition ${what} ${path}, which is not inside the install`);
  }
  return normalize(path);
};

/*
 * Checks what a definition says about where its archives' files go, before anything is downloaded:
 * each archive's `into` and `drop` stay inside the install (the root itself is a fine `into`, and
 * a path to drop is below it), and an appimage unpacks whole (strip 0, no member).
 */
const checkArchives = (archives: ReadonlyArray<Archive>): void => {
  for (const { into, drop, kind, strip, member } of archives) {
    if (!staysInside(into)) {
      throw new Error(`The definition unpacks into ${into}, which is not inside the install`);
    }
    for (const path of drop) belowRoot('drops', path);
    if (kind === 'appimage' && (strip !== 0 || member !== null)) {
      throw new Error('The definition strips or selects inside an AppImage, which unpacks whole');
    }
  }
};

/*
 * Writes the files and the program aliases a definition makes itself into the tree, before any
 * archive is merged in, so an archive that brings one of the paths is refused by the merge. An
 * alias is a symlink written relative to its own folder, so it holds wherever the install is
 * mounted; it may point at a file the archive brings later.
 */
const writeInstallFiles = (
  tree: string,
  files: ReadonlyArray<InstallFile>,
  aliases: ReadonlyArray<ProgramAlias>,
): void => {
  for (const { path, content, executable } of files) {
    const at = join(tree, belowRoot('writes', path));
    mkdirSync(dirname(at), { recursive: true, mode: 0o755 });
    const mode = executable ? 0o755 : 0o644;
    writeFileSync(at, content, { flag: 'wx', mode });
    chmodSync(at, mode);
  }
  for (const { path, target } of aliases) {
    const at = join(tree, belowRoot('links', path));
    const to = belowRoot('links to', target);
    mkdirSync(dirname(at), { recursive: true, mode: 0o755 });
    symlinkSync(relative(dirname(at), join(tree, to)), at);
  }
};

// Refuses a release whose archive has no digest of the algorithm's length, and one whose paths leave
// the install, before anything is downloaded.
const checkRelease = (definition: ToolchainDefinition, archives: ReadonlyArray<Archive>): void => {
  for (const { url, checksum } of archives) {
    const { algorithm, hex } = checksum;
    if (hex.length !== HEX_DIGITS[algorithm] || !/^[0-9a-f]+$/.test(hex)) {
      throw unverifiable(`${url} has no ${algorithm} from ${definition.vendor}`);
    }
  }
  checkArchives(archives);
};

export const createInstaller = ({
  root = toolchainsRoot(),
  unpackLimits = UNPACK_LIMITS,
}: {
  root?: string;
  // a test lowers them to reach them without a real wait or a real bomb
  unpackLimits?: UnpackLimits;
} = {}): Installer => {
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

  /*
   * Adds to an install the archives its pin does not list (by digest), in the order the release
   * gives them, then rewrites the pin with them. Only the merge below touches the install, and each
   * archive is downloaded, checked and unpacked in staging before it does; the install is writable
   * only while it runs, and frozen again whether it ends or fails. Answers the install as it was
   * when anything fails.
   */
  const completeInstall = async (
    definition: ToolchainDefinition,
    version: string,
    existing: Installed,
  ): Promise<Installed> => {
    const { path, pin } = existing;
    let missing: ReadonlyArray<Archive> = [];
    mkdirSync(stagingPath(root), { recursive: true, mode: 0o755 });
    const stage = await mkdtemp(join(stagingPath(root), `${definition.name}-${version}-`));
    try {
      const release = await definition.release(
        version,
        vendorGet(definition.label, definition.origins, METADATA_TIMEOUT_MS),
      );
      missing = release.filter(
        ({ checksum }) => !pin.archives.some(({ digest }) => digest === checksum.hex),
      );
      checkRelease(definition, missing);
      const added: Pin['archives'] = [];
      chmodSync(path, 0o755);
      try {
        // every archive is downloaded and checked before the first is merged: one that fails after
        // another was merged would leave that one's files in the install with no pin entry, and
        // the next attempt would then refuse them as files already there
        const parts: Array<{ part: string; pinned: Pin['archives'][number] }> = [];
        for (const [index, archive] of missing.entries()) {
          parts.push(
            await prepareArchive({ definition, archive, index, stage, limits: unpackLimits }),
          );
        }
        // what the merges put in the install: a failure after the first merge (two archives that
        // collide, a tree that fails its check, a pin that cannot be written) takes it out again,
        // since files in the install that no pin lists are refused as already there at every retry
        const created: Array<string> = [];
        try {
          for (const { part, pinned } of parts) {
            mergeInto(part, path, definition.label, created);
            added.push(pinned);
          }
          checkTree(path, definition.label, {
            ...STRICT_TREE,
            hardLinks: release.some(({ kind }) => kind === 'appimage'),
          });
          const completed: Pin = {
            ...pin,
            archives: [...pin.archives, ...added],
            diskBytes: freezeTree(path),
          };
          const next = `${pinPath(path)}.next`;
          writeFileSync(next, `${JSON.stringify(completed, null, 2)}\n`, { mode: 0o444 });
          renameSync(next, pinPath(path));
          return { ...existing, pin: completed };
        } catch (error) {
          // the folders the merges entered were frozen by freezeTree, and a folder cannot lose an entry read-only
          for (const merged of created.reverse()) {
            chmodSync(dirname(merged), 0o755);
            await forceRemove(merged);
          }
          await forceRemove(`${pinPath(path)}.next`);
          throw error;
        }
      } finally {
        freezeTree(path);
        chmodSync(path, 0o555);
      }
    } catch (error) {
      console.error(
        `Adding ${missing.length} missing archive(s) to ${definition.label} ${version} failed; it stays as it was`,
        error,
      );
      return existing;
    } finally {
      await forceRemove(stage);
    }
  };

  const installNow = async (
    definition: ToolchainDefinition,
    version: string,
  ): Promise<Installed> => {
    const existing = found(definition, version);
    if (existing !== null) {
      // a crash between the rename and the chmod below leaves the root writable
      chmodSync(existing.path, 0o555);
      const lacks = definition.requires?.some((path) => !existsSync(join(existing.path, path)));
      return lacks === true ? completeInstall(definition, version, existing) : existing;
    }
    const archives = await definition.release(
      version,
      vendorGet(definition.label, definition.origins, METADATA_TIMEOUT_MS),
    );
    checkRelease(definition, archives);
    mkdirSync(stagingPath(root), { recursive: true, mode: 0o755 });
    const stage = await mkdtemp(join(stagingPath(root), `${definition.name}-${version}-`));
    try {
      const tree = join(stage, 'tree');
      mkdirSync(tree, { mode: 0o755 });
      writeInstallFiles(
        tree,
        definition.files?.(version, installPath(root, definition.name, version)) ?? [],
        definition.aliases ?? [],
      );
      const pinned: Pin['archives'] = [];
      for (const [index, archive] of archives.entries()) {
        pinned.push(
          await addArchive({ definition, archive, index, stage, tree, limits: unpackLimits }),
        );
      }
      // again as a whole: a link that led nowhere in its own archive can lead out beside another's
      checkTree(tree, definition.label, {
        ...STRICT_TREE,
        hardLinks: archives.some(({ kind }) => kind === 'appimage'),
      });
      const diskBytes = freezeTree(tree);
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
