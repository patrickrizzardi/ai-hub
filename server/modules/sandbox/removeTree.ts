import { constants } from 'node:fs';
import { chmod, open, readdir, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

/*
 * Deletes a folder an agent may have written, and everything under it. A plain recursive rm cannot
 * empty a folder its owner may not write, and an agent can leave one behind on purpose
 * (`chmod 555`) or as a matter of course: Go makes its module cache read-only. So when the plain
 * removal is refused, every folder under the path is made writable by its owner and the removal
 * runs again.
 *
 * That walk acts on nothing outside the tree, even while an agent's process is still changing it
 * (an agent's own worktree_remove runs while its turn does): each folder is opened as a handle
 * with O_PATH | O_NOFOLLOW | O_DIRECTORY, which refuses a symlink and needs no permission on the
 * folder itself, and it is changed and listed through /proc/self/fd/<handle>, which names that
 * folder however its path changes meanwhile; a child is opened through its parent's handle the same
 * way. A folder swapped for a symlink mid-walk is skipped, never followed. The removal itself is the
 * platform's recursive rm, the same one every caller used before.
 *
 * Linux only, as the hub's image is. A path that does not exist is no error. Anything else that
 * stops the removal rejects.
 */

const REFUSED = new Set(['EACCES', 'EPERM', 'ENOTEMPTY']);

// O_PATH is Linux's, and node:fs does not name it: 010000000 on x86_64 and arm64
const O_PATH = 0o10000000;

// oxlint-disable-next-line no-bitwise -- open's flags are a bit set
const FOLDER_HANDLE = O_PATH | constants.O_NOFOLLOW | constants.O_DIRECTORY;

const SKIPPED = new Set(['ENOTDIR', 'ENOENT', 'ELOOP']);

// A handle on the folder at `path`, or null when it is not a folder (now) or is gone.
const folderAt = async (path: string): Promise<FileHandle | null> => {
  try {
    return await open(path, FOLDER_HANDLE);
  } catch (error) {
    if (SKIPPED.has((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
};

const openUp = async (folder: FileHandle): Promise<void> => {
  const self = `/proc/self/fd/${folder.fd}`;
  await chmod(self, 0o700);
  for (const entry of await readdir(self, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const child = await folderAt(`${self}/${entry.name}`);
    if (child === null) continue;
    try {
      await openUp(child);
    } finally {
      await child.close();
    }
  }
};

export const removeTree = async (path: string): Promise<void> => {
  try {
    await rm(path, { recursive: true, force: true });
    return;
  } catch (error) {
    if (!REFUSED.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  const root = await folderAt(path);
  if (root !== null) {
    try {
      await openUp(root);
    } finally {
      await root.close();
    }
  }
  await rm(path, { recursive: true, force: true });
};

export const removeTreeIn = async (parent: string, name: string): Promise<boolean> => {
  const folder = await folderAt(parent);
  if (folder === null) return false;
  try {
    await removeTree(`/proc/self/fd/${folder.fd}/${name}`);
    return true;
  } finally {
    await folder.close();
  }
};
