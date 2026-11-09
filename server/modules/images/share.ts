import { constants } from 'node:fs';
import { open, readlink, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { IMAGE_MAX_BYTES } from '../../../shared/validation/SessionImage';
import type { SessionImage } from '../../../shared/validation/SessionImage';
import { inspectImage } from './decode';
import { ImageError } from './errors';
import { storeAgentImage } from './store';

/*
 * An image an agent shares from its working directory (claude/tools/shareImage.ts): its bytes
 * copied into the session's images at the moment of the call, so a file changed or deleted later
 * changes nothing that was shared.
 *
 * The hub reads the file with its own privileges, which reach every user's worktrees and scratch
 * folders, so the path the model gives is confined here, never trusted: it is taken relative to the
 * run's working directory (`cwd`, the worktree, scratch folder or shared folder the session runs
 * in: sessions/sessionPlace.ts), or as an absolute path, and must resolve, every symlink followed,
 * to a regular file inside that directory's own real path. The file is then opened without following
 * a final symlink, and the path the open descriptor really names (/proc/self/fd) is checked again,
 * so a link swapped in between the check and the open reaches nothing outside. Anything else is
 * refused with a sentence for the agent; /tmp, which the hub drops at the end of each run, included.
 * At most 10 MB, and only an image decode.ts reads whole.
 */

const outside = (path: string): ImageError =>
  new ImageError(
    `${JSON.stringify(path)} is not a file inside your working directory. Save the image there (not in /tmp) and give its path relative to that directory.`,
    'invalid',
  );

const inside = (root: string, path: string): boolean =>
  path !== root && path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);

// The file's bytes and its real path relative to the directory, once confined to it.
const readConfined = async (
  cwd: string,
  path: string,
): Promise<{ data: Buffer; relativePath: string }> => {
  if (path.trim() === '' || path.includes('\0')) throw outside(path);
  const root = await realpath(cwd);
  const real = await realpath(isAbsolute(path) ? path : join(root, path)).catch(() => {
    throw new ImageError(
      `No file at ${JSON.stringify(path)} in your working directory.`,
      'invalid',
    );
  });
  if (!inside(root, real)) throw outside(path);
  // oxlint-disable-next-line no-bitwise -- open's flags are a bit set
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const handle = await open(real, flags);
  try {
    const opened = await readlink(`/proc/self/fd/${handle.fd}`);
    if (!inside(root, opened)) throw outside(path);
    const stats = await handle.stat();
    if (!stats.isFile()) throw outside(path);
    if (stats.size > IMAGE_MAX_BYTES) {
      throw new ImageError('An image can be at most 10 MB.', 'invalid');
    }
    const data = Buffer.alloc(stats.size);
    const { bytesRead } = await handle.read(data, 0, stats.size, 0);
    return { data: data.subarray(0, bytesRead), relativePath: relative(root, opened) };
  } finally {
    await handle.close();
  }
};

export const shareImage = async (input: {
  userId: number;
  sessionId: string;
  cwd: string;
  path: string;
}): Promise<SessionImage> => {
  const { data, relativePath } = await readConfined(input.cwd, input.path);
  const { mime, width, height } = await inspectImage(data);
  return storeAgentImage({
    sessionId: input.sessionId,
    userId: input.userId,
    name: basename(relativePath).slice(0, 255),
    path: relativePath,
    mime,
    width,
    height,
    data,
  });
};
