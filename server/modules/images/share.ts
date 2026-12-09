import { constants } from 'node:fs';
import { open, readlink, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { IMAGE_MAX_BYTES } from '../../../shared/validation/SessionImage';
import type { SessionImage } from '../../../shared/validation/SessionImage';
import type { RunScratch } from '../claude/runScratch';
import { hubPathOf } from '../sandbox/worktreeMount';
import { inspectImage } from './decode';
import { ImageError } from './errors';
import { storeAgentImage } from './store';

/*
 * An image an agent shares (claude/tools/shareImage.ts): its bytes copied into the session's images
 * at the moment of the call, so a file changed or deleted later changes nothing that was shared.
 *
 * Where it may come from: the run's working directory (`cwd`, the worktree, scratch folder or
 * shared folder the session runs in: sessions/sessionPlace.ts), by a path relative to it or an
 * absolute one, and the running agent's own sandbox scratch (`scratch`, claude/runScratch.ts):
 * its /tmp and its HOME, named by the paths the agent sees inside the sandbox, which the hub maps
 * to where they really are. The scratch is the one place an agent working in a project's shared
 * folder, which is mounted read-only, can save a file, and it is removed when the run's process
 * exits; the copy is taken at the call.
 *
 * The hub reads the file with its own privileges, which reach every user's worktrees and scratch
 * folders, so the path the model gives is confined here, never trusted: it must resolve, every
 * symlink followed, to a regular file inside the real path of the folder it names (the working
 * directory, the scratch /tmp or HOME), and a name that only starts with that folder's name (a
 * sibling `<folder>-evil`) is outside it. The file is then opened without following a final
 * symlink, and the path the open descriptor really names (/proc/self/fd) is checked again, so a link
 * swapped in between the check and the open reaches nothing outside. Anything else is refused with
 * a sentence for the agent. At most 10 MB, and only an image decode.ts reads whole.
 *
 * readConfined is the confined read itself, with the cap and the noun of its refusals as a
 * parameter, so share_file (files/share.ts) reads a file exactly as share_image reads an image.
 */

// What a read is for: the noun its refusals use and the most bytes it takes. share_image reads an
// image (IMAGE_MAX_BYTES), share_file a file (FILE_MAX_BYTES, files/share.ts).
export interface ConfinedRead {
  noun: 'image' | 'file';
  maxBytes: number;
}

const IMAGE_READ: ConfinedRead = { noun: 'image', maxBytes: IMAGE_MAX_BYTES };

const outside = (path: string, { noun }: ConfinedRead): ImageError =>
  new ImageError(
    `${JSON.stringify(path)} is not inside your working directory, your /tmp, your HOME folder or your tool-results folder. Save the ${noun} in one of them and give its path.`,
    'invalid',
  );

const inside = (root: string, path: string): boolean =>
  path !== root && path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);

// Whether `path` is `folder` itself or under it, as text, before anything is resolved.
const under = (folder: string, path: string): boolean =>
  path === folder || path.startsWith(`${folder}/`);

// The hub's folder a path names, the path in it, and how the agent sees that folder.
interface Target {
  folder: string;
  path: string;
  // the folder as the agent names it; '' for the working directory, whose paths are shown relative
  shown: string;
  // a folder the real `folder` must also lie inside, once both are resolved
  anchor?: string;
}

// The positions of a resume directory's tool-results folder: projects/<workspace>/<session>/tool-results
const TOOL_RESULTS_DEPTH = 4;

// The run's tool-results folder a path names, as the target it is read from; undefined for any other path.
const toolResultsTarget = (resumeDir: string, path: string): Target | undefined => {
  if (!under(resumeDir, path)) return undefined;
  const parts = relative(resumeDir, path).split(sep);
  const [projects, , , toolResults] = parts;
  if (
    parts.length <= TOOL_RESULTS_DEPTH ||
    projects !== 'projects' ||
    toolResults !== 'tool-results' ||
    path.split(sep).includes('..')
  ) {
    return undefined;
  }
  const folder = join(resumeDir, ...parts.slice(0, TOOL_RESULTS_DEPTH));
  return { folder, path, shown: folder, anchor: resumeDir };
};

// The working directory is looked at first: inside the sandbox it is mounted over /tmp and HOME
// at its own path, so a path in it means it even where it lies under one of them.
const targetOf = (cwd: string, scratch: RunScratch | undefined, given: string): Target => {
  const path = hubPathOf(cwd, given);
  if (!isAbsolute(path) || under(cwd, path)) {
    return { folder: cwd, path: isAbsolute(path) ? path : join(cwd, path), shown: '' };
  }
  // before /tmp: the resume directory is a folder of the hub's own /tmp, not of the sandbox's
  const toolResults =
    scratch?.resumeDir === undefined ? undefined : toolResultsTarget(scratch.resumeDir, path);
  if (toolResults !== undefined) return toolResults;
  if (scratch !== undefined && under('/tmp', path)) {
    return { folder: scratch.tmp, path: join(scratch.tmp, relative('/tmp', path)), shown: '/tmp' };
  }
  const { home } = scratch ?? {};
  if (home !== undefined && under(home.inside, path)) {
    return {
      folder: home.outside,
      path: join(home.outside, relative(home.inside, path)),
      shown: home.inside,
    };
  }
  return { folder: cwd, path, shown: '' };
};

// The file's bytes and its path as the agent knows it, once confined to the folder it names.
// O(size) time and memory, at most `read.maxBytes`.
export const readConfined = async (
  cwd: string,
  scratch: RunScratch | undefined,
  path: string,
  read: ConfinedRead,
): Promise<{ data: Buffer; shownPath: string }> => {
  if (path.trim() === '' || path.includes('\0')) throw outside(path, read);
  const target = targetOf(cwd, scratch, path);
  const root = await realpath(target.folder).catch(() => {
    throw new ImageError(`No file at ${JSON.stringify(path)}.`, 'invalid');
  });
  if (target.anchor !== undefined && !inside(await realpath(target.anchor), root)) {
    throw outside(path, read);
  }
  const real = await realpath(target.path).catch(() => {
    throw new ImageError(`No file at ${JSON.stringify(path)}.`, 'invalid');
  });
  if (!inside(root, real)) throw outside(path, read);
  // oxlint-disable-next-line no-bitwise -- open's flags are a bit set
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const handle = await open(real, flags);
  try {
    const opened = await readlink(`/proc/self/fd/${handle.fd}`);
    if (!inside(root, opened)) throw outside(path, read);
    const stats = await handle.stat();
    if (!stats.isFile()) throw outside(path, read);
    if (stats.size > read.maxBytes) {
      throw new ImageError(
        `${read.noun === 'image' ? 'An image' : 'A file'} can be at most ${read.maxBytes / 1024 / 1024} MB.`,
        'invalid',
      );
    }
    const data = Buffer.alloc(stats.size);
    const { bytesRead } = await handle.read(data, 0, stats.size, 0);
    const within = relative(root, opened);
    return {
      data: data.subarray(0, bytesRead),
      shownPath: target.shown === '' ? within : join(target.shown, within),
    };
  } finally {
    await handle.close();
  }
};

export const shareImage = async (input: {
  userId: number;
  sessionId: string;
  cwd: string;
  // the running agent's sandbox scratch; absent when no process of the session runs
  scratch?: RunScratch | undefined;
  path: string;
}): Promise<SessionImage> => {
  const { data, shownPath } = await readConfined(input.cwd, input.scratch, input.path, IMAGE_READ);
  const { mime, width, height } = await inspectImage(data);
  return storeAgentImage({
    sessionId: input.sessionId,
    userId: input.userId,
    name: basename(shownPath).slice(0, 255),
    path: shownPath,
    mime,
    width,
    height,
    data,
  });
};
