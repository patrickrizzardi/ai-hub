import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';

/*
 * Connects to an editor's unix socket in a way the editor cannot redirect. The socket's folder is
 * bound read-write into the editor's sandbox, so code in the editor (a terminal command, an
 * extension, a task) can replace the socket with a symlink to any other socket the hub can reach:
 * the services daemon's, which is every project's services and their data, or another project's
 * editor. A connect by path would follow it (shown by a run: .claude/spikes/editor-seam-findings.md,
 * section 2). So the path is opened as a handle with O_PATH | O_NOFOLLOW, which opens a symlink as
 * itself instead of following it, fstat must say the handle is a socket, and the connect goes to
 * /proc/self/fd/<handle>, which names that very file however the path changes meanwhile. A check of
 * the path followed by a connect to the path is no fix: the file can be swapped between the two.
 *
 * Only the last part of the path can be swapped: the folder is a mount point inside the sandbox,
 * and everything above it is the hub's own scratch, which the sandbox does not see.
 *
 * Every connection makes a new handle, kept open until the connect has settled. Throws
 * EditorSocketRefused for anything that is not a socket (a symlink, a file, a folder, a FIFO); a
 * missing path throws the platform's ENOENT.
 */

// O_PATH is Linux's, and node:fs does not name it: 010000000 on x86_64 and arm64 (as removeTree.ts)
const O_PATH = 0o10000000;
// oxlint-disable-next-line no-bitwise -- open's flags are a bit set
const PINNED = O_PATH | constants.O_NOFOLLOW;

export class EditorSocketRefused extends Error {}

// A connection to the socket the handle holds; the handle is closed when it throws.
const connectHandle = (handle: number, path: string): Socket => {
  try {
    const found = fstatSync(handle);
    if (!found.isSocket()) {
      throw new EditorSocketRefused(
        `${path} is not a socket${found.isSymbolicLink() ? ' (it is a symlink)' : ''}`,
      );
    }
    return createConnection({ path: `/proc/self/fd/${handle}` });
  } catch (error) {
    closeSync(handle);
    throw error;
  }
};

export const connectPinned = (path: string): Socket => {
  const handle = openSync(path, PINNED);
  const socket = connectHandle(handle, path);
  let closed = false;
  const release = (): void => {
    if (closed) return;
    closed = true;
    closeSync(handle);
  };
  socket.once('connect', release);
  socket.once('error', release);
  socket.once('close', release);
  return socket;
};

// connectPinned for a caller that answers a refusal or a missing socket the same way: null then.
export const tryConnectPinned = (path: string): Socket | null => {
  try {
    return connectPinned(path);
  } catch {
    return null;
  }
};
