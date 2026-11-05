import { mkdirSync, renameSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { removeTree } from '../sandbox/removeTree';

/*
 * Where project workspaces live on disk. PROJECTS_ROOT (default /workspaces, a volume in
 * compose.yml) is outside the hub's own tree on purpose: an agent launched in a project gets that
 * directory as its working directory, and it must not be the hub's source or its .env.
 *
 * A workspace is PROJECTS_ROOT/<uuid>. The uuid is minted here and nothing a user typed (a project
 * name, an address) ever becomes part of a path, so there is no path to traverse. Anything that
 * touches a workspace first asks isWorkspacePath: a stored path that is not a direct child of
 * PROJECTS_ROOT is refused, so a corrupted row can neither delete nor launch in a directory
 * elsewhere.
 *
 * A session started with no project (sessions/dispatch.ts) runs in a scratch folder instead:
 * PROJECTS_ROOT/.scratch/<session id>, empty when each run starts and removed when the run closes.
 * Its conversation is stored in the database (claude/sessionStore.ts), never in the folder, so
 * nothing is lost with it, and the path stays the same for every run of the session. The scratch
 * root is never a workspace (isWorkspacePath refuses it), so no project row can name it, launch in
 * it or delete it; only isScratchPath admits a path under it, and only a session's own folder.

 */

const SCRATCH_DIR = '.scratch';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Read on every call rather than once at import, so a test can point it at a scratch directory.
// Refuses the filesystem root: every top-level directory would then count as a workspace.
export const projectsRoot = (): string => {
  const root = resolve(Bun.env['PROJECTS_ROOT'] ?? '/workspaces');
  if (dirname(root) === root) throw new Error('PROJECTS_ROOT must not be the filesystem root');
  return root;
};

export const newWorkspacePath = (): string => join(projectsRoot(), crypto.randomUUID());

// True only for a direct child of PROJECTS_ROOT, compared after resolving "." and ".." segments,
// and never the scratch root.
export const isWorkspacePath = (path: string): boolean => {
  const resolved = resolve(path);
  return (
    dirname(resolved) === projectsRoot() &&
    resolved !== projectsRoot() &&
    basename(resolved) !== SCRATCH_DIR
  );
};

export const scratchRoot = (): string => join(projectsRoot(), SCRATCH_DIR);

// The scratch folder of a session with no project; throws for anything but a session id.
export const scratchPath = (sessionId: string): string => {
  const id = sessionId.toLowerCase();
  if (!UUID.test(id)) throw new Error('A scratch folder belongs to a session id');
  return join(scratchRoot(), id);
};

// True only for a session's own scratch folder, compared after resolving "." and ".." segments.
export const isScratchPath = (path: string): boolean => {
  const resolved = resolve(path);
  return dirname(resolved) === scratchRoot() && UUID.test(basename(resolved));
};

// Makes the session's scratch folder, and the scratch root with it; a folder already there is kept.
export const makeScratch = (sessionId: string): string => {
  const path = scratchPath(sessionId);
  mkdirSync(path, { recursive: true });
  return path;
};

/*
 * Removes the session's scratch folder, read-only folders the agent left in it included
 * (sandbox/removeTree.ts). Synchronous up to the rename that takes the folder off its
 * path, so a run that starts right after this returns makes a fresh folder and never shares one that
 * is being deleted; the deletion itself runs in the background under a name no session has. A folder
 * already gone is nothing to remove. Never throws: it runs where a run has just closed.
 */
export const dropScratch = (sessionId: string): void => {
  const path = scratchPath(sessionId);
  const trash = join(scratchRoot(), `.removing-${crypto.randomUUID()}`);
  try {
    renameSync(path, trash);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    console.error(`Removing scratch folder ${path} failed`, error);
    return;
  }
  removeTree(trash).catch((error: unknown) => {
    console.error(`Removing scratch folder ${trash} failed`, error);
  });
};

// A workspace folder the conversion moved aside (projects/convert.ts): its rerun or the owner
// removes it, never the sweep.
export const CONVERTED_ASIDE = '.converted-';

// Removes everything under the scratch root but the conversion's moved-aside folders, at start-up,
// when no run can be using it (main.ts).
export const sweepScratch = async (): Promise<void> => {
  const names = await readdir(scratchRoot()).catch(() => []);
  for (const name of names) {
    if (!name.startsWith(CONVERTED_ASIDE)) {
      await removeTree(join(scratchRoot(), name));
    }
  }
};

// Removes a workspace directory. Returns false, and removes nothing, for a path that is not a
// workspace; an already-missing directory is not an error.
export const removeWorkspace = async (path: string): Promise<boolean> => {
  if (!isWorkspacePath(path)) return false;
  await rm(path, { recursive: true, force: true });
  return true;
};
