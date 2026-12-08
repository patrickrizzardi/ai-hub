import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

/*
 * Writes a file the hub made into a folder an agent can write (its sandbox /tmp), in a way the agent
 * cannot redirect. The agent's processes run as the hub's own OS user (claude/confine.ts), so a
 * write by path would follow any symlink the agent planted there (`/tmp/ssh-fetch -> /app/server`)
 * and land, with the hub's rights, anywhere the hub can write. So every folder is opened as a handle
 * with O_PATH | O_NOFOLLOW | O_DIRECTORY, which refuses a symlink, and the next part is reached
 * through /proc/self/fd/<handle>, which names that very folder however its path changes meanwhile
 * (as removeTree.ts and editor/socket.ts). The file itself is made with O_CREAT | O_EXCL |
 * O_NOFOLLOW, so it is always new and never a symlink's target. A check of the path followed by a
 * write to the path is no fix: the agent can swap a part between the two.
 *
 * `root` is trusted: it is the hub's path of the folder the sandbox mounts, so no part of it is the
 * agent's to swap. Linux only, as the hub's image is. O(folders + bytes) time, O(1) extra memory.
 */

// O_PATH is Linux's, and node:fs does not name it: 010000000 on x86_64 and arm64 (as removeTree.ts)
const O_PATH = 0o10000000;
// oxlint-disable-next-line no-bitwise -- open's flags are a bit set
const FOLDER_HANDLE = O_PATH | constants.O_NOFOLLOW | constants.O_DIRECTORY;
// oxlint-disable-next-line no-bitwise -- open's flags are a bit set
const NEW_FILE = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
const FILE_MODE = 0o600;

const through = (folder: FileHandle, name: string): string => `/proc/self/fd/${folder.fd}/${name}`;

// The folder `name` inside `parent`, made if missing; refused (ELOOP, ENOTDIR) when it is not one.
const folderIn = async (parent: FileHandle, name: string): Promise<FileHandle> => {
  await mkdir(through(parent, name)).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  return open(through(parent, name), FOLDER_HANDLE);
};

/*
 * Writes `bytes` as a new file at root/folders.../name, making the folders as needed. Each of
 * `folders` and `name` is one plain path part (no slash, not . or ..). Rejects when any part is a
 * symlink or not a folder, or when the file already exists.
 */
export const placeNewFile = async (
  root: string,
  folders: ReadonlyArray<string>,
  name: string,
  bytes: Uint8Array,
): Promise<void> => {
  for (const part of [...folders, name]) {
    if (part === '' || part === '.' || part === '..' || part.includes('/') || part.includes('\0')) {
      throw new Error(`${JSON.stringify(part)} is not one plain path part`);
    }
  }
  const held: Array<FileHandle> = [];
  try {
    let folder = await open(root, FOLDER_HANDLE);
    held.push(folder);
    for (const part of folders) {
      folder = await folderIn(folder, part);
      held.push(folder);
    }
    const file = await open(through(folder, name), NEW_FILE, FILE_MODE);
    try {
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }
  } finally {
    await Promise.all(held.map(async (handle) => handle.close()));
  }
};
