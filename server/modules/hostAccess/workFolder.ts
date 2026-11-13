import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * The hub-only folders server access keeps its sockets in: a root, and one folder under it for each
 * connection, holding that connection's ssh-agent socket and ControlMaster socket (nothing else:
 * no key and no host key is ever written). The root is the hub's own temp directory, so a confined
 * agent, which gets a /tmp of its own and none of the hub's tree (claude/confine.ts), cannot see
 * it; a socket in it is a live connection or a loaded key, so it is as private as a key.
 * server/test/server-access-confinement.test.ts proves that an agent's Bash reaches none of it.
 *
 * Mode 0700, owned by the hub's user, not a symlink: opening refuses anything else rather than
 * trust a folder someone else could have made first.
 */

const FOLDER_MODE = 0o700;

export interface ConnectionFolder {
  readonly path: string;
  remove(): void;
}

export interface WorkFolder {
  readonly path: string;
  // a new empty folder for one connection
  connectionFolder(): ConnectionFolder;
}

export const defaultWorkFolderPath = (): string =>
  join(tmpdir(), `hub-server-access-${process.getuid?.() ?? 0}`);

// Whether lstat's answer is a real folder (not a symlink to one) of the hub's own user: the root
// sits in a shared temp directory under a name anyone can predict, so someone else may have made it.
export const isHubOwnedFolder = (stats: Stats): boolean =>
  stats.isDirectory() && stats.uid === process.getuid?.();

export const openWorkFolder = (path: string): WorkFolder => {
  mkdirSync(path, { recursive: true, mode: FOLDER_MODE });
  if (!isHubOwnedFolder(lstatSync(path))) {
    throw new Error(`${path} is not a folder owned by the hub's user`);
  }
  chmodSync(path, FOLDER_MODE);
  return {
    path,
    connectionFolder: () => {
      // mkdtemp makes it 0700 and with a name no one can guess
      const folder = mkdtempSync(join(path, 'c-'));
      return {
        path: folder,
        remove: () => {
          rmSync(folder, { recursive: true, force: true });
        },
      };
    },
  };
};
