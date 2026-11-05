import {
  accessSync,
  chmodSync,
  constants,
  lstatSync,
  readdirSync,
  readlinkSync,
  renameSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { ToolchainsError } from './errors';

/*
 * The check every unpacked tree passes before it becomes an install (install.ts), the merge of a
 * release's archives into one tree, the freeze that makes it read-only, and the removal the
 * installer uses for staging folders and removed versions.
 *
 * tar refuses, within one run, a member that climbs out with `..`, a hard link to a file outside,
 * and a write through a symlink that same run created. It does not guard a symlink an earlier run
 * left: a second archive unpacked into the same folder writes straight through it, wherever it
 * leads. So install.ts unpacks every archive into a fresh, empty folder of its own, runs checkTree
 * on that folder before anything else touches it, and only then moves it into the install with
 * mergeInto, which never writes through a symlink either. tar keeps the archive's modes (install.ts
 * runs it with --same-permissions), so what it unpacked is what the archive asked for. checkTree
 * refuses, failing the whole install:
 *  - anything that is not a file, a folder or a symlink (a fifo, a socket, a device)
 *  - a setuid or setgid bit, or a world-writable mode, on anything but a symlink
 *  - a file with more than one name (a hard link): its other name could be outside the tree, and
 *    the freeze would change that file's mode too; tar unpacks every real toolchain's files as
 *    separate files
 *  - a folder the hub cannot list
 *  - a symlink that is absolute, or that leads outside the tree when followed the way the kernel
 *    follows it, through every symlink on the way (`a -> .` then `b -> a/..` leaves, though
 *    `b`'s own text stays inside), or that loops
 * A symlink to something the tree does not hold, inside it, is allowed: once the tree is read-only
 * nothing can be created there. That is also why the merged install is checked once more as a
 * whole: a symlink that pointed at nothing in its own archive's folder can lead out once another
 * archive's folder is beside it.
 *
 * The walk never follows a symlink into a folder, so it sees only what is inside the tree. It runs
 * synchronously: the four real toolchains walk in 1 to 41 ms (findings §6).
 */

const MAX_LINKS = 40;

const MAX_LISTED = 5;

// oxlint-disable-next-line no-bitwise -- a file mode is a bit field
const hasAny = (mode: number, bits: number): boolean => (mode & bits) !== 0;

// The mode with every write bit taken off, its permission and special bits otherwise kept.
// oxlint-disable-next-line no-bitwise -- a file mode is a bit field
const readOnly = (mode: number): number => mode & 0o7777 & ~0o222;

// The mode with its owner's write bit added, its permission and special bits otherwise kept.
// oxlint-disable-next-line no-bitwise -- a file mode is a bit field
const ownerWritable = (mode: number): number => (mode & 0o7777) | 0o200;

const lstatOrNull = (path: string): Stats | null => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

type Leads = 'inside' | 'outside';

/*
 * Where `target`, read from a symlink in the folder `from` (segments under the root, every one a
 * real folder), leads: 'outside' once a step leaves the root, else 'inside' (a step that does not
 * exist ends the walk inside, since nothing past it can be reached). `followed` counts the links
 * on the way, so a loop is 'outside' too.
 */
const follow = (
  root: string,
  from: ReadonlyArray<string>,
  target: string,
  followed: { count: number },
): { leads: Leads; at: Array<string> } => {
  if (target.startsWith('/')) return { leads: 'outside', at: [] };
  let at = [...from];
  for (const part of target.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (at.length === 0) return { leads: 'outside', at };
      at.pop();
      continue;
    }
    const next = [...at, part];
    const stats = lstatOrNull(join(root, ...next));
    if (stats === null) return { leads: 'inside', at: next };
    if (!stats.isSymbolicLink()) {
      at = next;
      continue;
    }
    followed.count += 1;
    if (followed.count > MAX_LINKS) return { leads: 'outside', at };
    const through = follow(root, at, readlinkSync(join(root, ...next)), followed);
    if (through.leads === 'outside') return through;
    ({ at } = through);
  }
  return { leads: 'inside', at };
};

const kindOf = (stats: Stats): string => {
  if (stats.isFIFO()) return 'a fifo';
  if (stats.isSocket()) return 'a socket';
  if (stats.isCharacterDevice() || stats.isBlockDevice()) return 'a device';
  return 'not a file, a folder or a symlink';
};

// ToolchainsError archiveRefused for `what` (an archive, or a release's archives), naming up to
// five of the reasons.
const refusal = (what: string, refused: ReadonlyArray<string>): ToolchainsError => {
  const more = refused.length > MAX_LISTED ? ` and ${refused.length - MAX_LISTED} more` : '';
  return new ToolchainsError(
    `${what} refused: ${refused.slice(0, MAX_LISTED).join('; ')}${more}`,
    'conflict',
    'archiveRefused',
  );
};

// The folder's entries, or null when the hub may not list it or look inside it (no read or no
// search bit for its owner).
const entriesOrNull = (path: string): Array<string> | null => {
  try {
    // oxlint-disable-next-line no-bitwise -- access modes are a bit field
    accessSync(path, constants.R_OK | constants.X_OK);
    return readdirSync(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EACCES' || code === 'EPERM') return null;
    throw error;
  }
};

/*
 * Refuses the tree at `root` (ToolchainsError archiveRefused, naming up to five entries) when it
 * holds anything the rules above refuse. It changes nothing on disk: freezeTree does that, once the
 * whole install has passed.
 */
export const checkTree = (root: string, label: string): void => {
  const refused: Array<string> = [];
  const visit = (path: string): void => {
    const name = relative(root, path) || '.';
    const stats = lstatSync(path);
    if (stats.isSymbolicLink()) {
      const target = readlinkSync(path);
      const from = relative(root, path).split(sep).slice(0, -1);
      if (follow(root, from, target, { count: 0 }).leads === 'outside') {
        refused.push(`${name} is a symlink that leads outside the install (-> ${target})`);
      }
      return;
    }
    if (hasAny(stats.mode, 0o6000)) refused.push(`${name} has a setuid or setgid bit`);
    if (hasAny(stats.mode, 0o002)) refused.push(`${name} is world-writable`);
    if (stats.isDirectory()) {
      const entries = entriesOrNull(path);
      if (entries === null) refused.push(`${name} is a folder the hub cannot read`);
      for (const entry of entries ?? []) visit(join(path, entry));
    } else if (!stats.isFile()) {
      refused.push(`${name} is ${kindOf(stats)}`);
    } else if (stats.nlink > 1) {
      refused.push(`${name} is a hard link (one file with ${stats.nlink} names)`);
    }
  };
  visit(root);
  if (refused.length > 0) throw refusal(`${label}'s archive was`, refused);
};

/*
 * Moves everything in the folder `from` into the folder `into`, leaving `from` empty; `from` must
 * have passed checkTree. An entry `into` does not hold is moved in with one rename: a symlink as
 * the link itself, a folder with everything in it. Where both hold a real folder of one name, the
 * two are merged the same way, one level down. Any other pair under one name (two files, a file and
 * a folder, a symlink on either side) refuses the install (ToolchainsError archiveRefused): the
 * merge never writes through a symlink, and never replaces what an earlier archive brought, as
 * tar's --keep-old-files refuses within one archive.
 *
 * Moving a folder to a new parent needs the folder writable, and so does moving entries out of it
 * or into it, so each folder the merge moves or enters gets its owner's write bit; freezeTree takes
 * every write bit off afterwards.
 */
export const mergeInto = (from: string, into: string, label: string): void => {
  const refused: Array<string> = [];
  const merge = (source: string, target: string): void => {
    for (const entry of readdirSync(source)) {
      const ours = join(source, entry);
      const theirs = join(target, entry);
      const ourStats = lstatSync(ours);
      const theirStats = lstatOrNull(theirs);
      if (theirStats === null) {
        if (ourStats.isDirectory()) chmodSync(ours, ownerWritable(ourStats.mode));
        renameSync(ours, theirs);
      } else if (ourStats.isDirectory() && theirStats.isDirectory()) {
        chmodSync(ours, ownerWritable(ourStats.mode));
        chmodSync(theirs, ownerWritable(theirStats.mode));
        merge(ours, theirs);
      } else {
        refused.push(`${relative(into, theirs)} is in more than one of them`);
      }
    }
  };
  merge(from, into);
  if (refused.length > 0) throw refusal(`${label}'s archives were`, refused);
};

/*
 * Makes everything below `root` read-only, never following a symlink, and answers the tree's size
 * on disk in bytes: the blocks every entry takes, as `du` counts them. The root keeps its mode: the
 * caller still writes the pin into it and renames it, and makes it read-only after. Only for a tree
 * that has passed checkTree.
 */
export const freezeTree = (root: string): number => {
  let diskBytes = 0;
  const visit = (path: string): void => {
    const stats = lstatSync(path);
    diskBytes += stats.blocks * 512;
    if (stats.isSymbolicLink()) return;
    if (stats.isDirectory()) {
      for (const entry of readdirSync(path)) visit(join(path, entry));
    }
    if (path !== root) chmodSync(path, readOnly(stats.mode));
  };
  visit(root);
  return diskBytes;
};

/*
 * Deletes `path` and everything under it, read-only folders included (an install, or a staging
 * folder whose archive made a folder read-only): each folder is made writable first, without
 * following any symlink, since a plain recursive rm cannot empty a folder it may not write. A path
 * that does not exist is no error.
 */
export const forceRemove = async (path: string): Promise<void> => {
  const open = (dir: string): void => {
    chmodSync(dir, 0o700);
    for (const entry of readdirSync(dir)) {
      const child = join(dir, entry);
      if (lstatSync(child).isDirectory()) open(child);
    }
  };
  const stats = lstatOrNull(path);
  if (stats === null) return;
  if (stats.isDirectory()) open(path);
  await rm(path, { recursive: true, force: true });
};
