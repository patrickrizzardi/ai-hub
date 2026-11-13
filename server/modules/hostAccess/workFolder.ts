import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * The hub-only folder host access works in: the pinned known_hosts file and the ControlMaster
 * sockets of the open admin connections. Private keys are never copied here (they stay where
 * config.ts names them). It is the hub's own temp directory, so a confined agent, which gets a /tmp
 * of its own and none of the hub's tree (claude/confine.ts), cannot see it; a socket in it is a
 * live admin connection, so it is as private as a key. server/test/host-access-confinement.test.ts
 * proves that an agent's Bash reaches none of it.
 *
 * Mode 0700, owned by the hub's user, not a symlink: opening refuses anything else rather than
 * trust a folder someone else could have made first.
 */

const FOLDER_MODE = 0o700;
const FILE_MODE = 0o600;
const NAME_PATTERN = /^[a-z0-9][a-z0-9_.-]*$/;
// the longest a unix socket path may be (sun_path is 108 bytes with its NUL; 104 on the BSDs)
const MAX_SOCKET_PATH = 100;
const SOCKET_PREFIX = 'cm-';
const SOCKET_HASH_LENGTH = 16;

export interface WorkFolder {
  readonly path: string;
  // writes `content` as <name> (0600, atomically) and returns its path
  write(name: string, content: string): string;
  // the ControlMaster socket path of one admin connection
  controlPath(adminKey: string): string;
  // every control socket path in the folder, for closing the ones a dead hub left behind
  controlPaths(): Array<string>;
  remove(): void;
}

export const defaultWorkFolderPath = (): string =>
  join(tmpdir(), `hub-host-access-${process.getuid?.() ?? 0}`);

export const openWorkFolder = (path: string): WorkFolder => {
  mkdirSync(path, { recursive: true, mode: FOLDER_MODE });
  const stats = lstatSync(path);
  if (!stats.isDirectory() || stats.uid !== process.getuid?.()) {
    throw new Error(`${path} is not a folder owned by the hub's user`);
  }
  chmodSync(path, FOLDER_MODE);
  const controlPath = (adminKey: string): string => {
    const socket = join(
      path,
      `${SOCKET_PREFIX}${createHash('sha256').update(adminKey).digest('hex').slice(0, SOCKET_HASH_LENGTH)}`,
    );
    if (socket.length > MAX_SOCKET_PATH) {
      throw new Error(`${socket} is too long for a unix socket; use a shorter folder`);
    }
    return socket;
  };
  return {
    path,
    write: (name, content) => {
      if (!NAME_PATTERN.test(name)) throw new Error(`${name} is not a file name host access uses`);
      const target = join(path, name);
      // created 0600 and renamed over the target, so no reader ever sees a half-written or
      // looser-moded file
      const partial = `${target}.partial`;
      writeFileSync(partial, content, { mode: FILE_MODE });
      renameSync(partial, target);
      return target;
    },
    controlPath,
    controlPaths: () =>
      readdirSync(path)
        .filter((name) => name.startsWith(SOCKET_PREFIX))
        .map((name) => join(path, name)),
    remove: () => {
      rmSync(path, { recursive: true, force: true });
    },
  };
};
