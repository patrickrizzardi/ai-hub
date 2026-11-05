import { chmodSync, lstatSync, readdirSync, readlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { ToolchainsError } from './errors';

/*
 * The check every unpacked tree passes before it becomes an install (install.ts), and the removal
 * the installer uses for staging folders and removed versions.
 *
 * tar has already refused a member that climbs out with `..`, a hard link to a file outside, and a
 * write through a symlink; it keeps the archive's modes (install.ts runs it with
 * --same-permissions), so what it unpacked is what the archive asked for. The walk then refuses,
 * failing the whole install:
 *  - anything that is not a file, a folder or a symlink (a fifo, a socket, a device)
 *  - a setuid or setgid bit, or a world-writable mode, on anything but a symlink
 *  - a symlink that is absolute, or that leads outside the tree when followed the way the kernel
 *    follows it, through every symlink on the way (`a -> .` then `b -> a/..` leaves, though
 *    `b`'s own text stays inside), or that loops
 * A symlink to something the tree does not hold, inside it, is allowed: once the tree is read-only
 * nothing can be created there.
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

/*
 * Refuses the tree at `root` (ToolchainsError archiveRefused, naming up to five entries) when it
 * holds anything the rules above refuse; otherwise makes everything below the root read-only, and
 * answers the tree's size on disk in bytes: the blocks every entry takes, as `du` counts them. The
 * root keeps its mode: the caller still writes the pin into it and renames it, and makes it
 * read-only after.
 */
export const auditAndFreeze = (root: string, label: string): number => {
  const refused: Array<string> = [];
  let diskBytes = 0;
  const visit = (path: string): void => {
    const name = relative(root, path) || '.';
    const stats = lstatSync(path);
    diskBytes += stats.blocks * 512;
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
      for (const entry of readdirSync(path)) visit(join(path, entry));
    } else if (!stats.isFile()) {
      refused.push(`${name} is ${kindOf(stats)}`);
      return;
    }
    if (path !== root) chmodSync(path, readOnly(stats.mode));
  };
  visit(root);
  if (refused.length > 0) {
    const more = refused.length > MAX_LISTED ? ` and ${refused.length - MAX_LISTED} more` : '';
    throw new ToolchainsError(
      `${label}'s archive was refused: ${refused.slice(0, MAX_LISTED).join('; ')}${more}`,
      'conflict',
      'archiveRefused',
    );
  }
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
