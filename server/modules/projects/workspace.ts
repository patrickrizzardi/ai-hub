import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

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
 */

// Read on every call rather than once at import, so a test can point it at a scratch directory.
// Refuses the filesystem root: every top-level directory would then count as a workspace.
export const projectsRoot = (): string => {
  const root = resolve(Bun.env['PROJECTS_ROOT'] ?? '/workspaces');
  if (dirname(root) === root) throw new Error('PROJECTS_ROOT must not be the filesystem root');
  return root;
};

export const newWorkspacePath = (): string => join(projectsRoot(), crypto.randomUUID());

// True only for a direct child of PROJECTS_ROOT, compared after resolving "." and ".." segments.
export const isWorkspacePath = (path: string): boolean => {
  const resolved = resolve(path);
  return dirname(resolved) === projectsRoot() && resolved !== projectsRoot();
};

// Removes a workspace directory. Returns false, and removes nothing, for a path that is not a
// workspace; an already-missing directory is not an error.
export const removeWorkspace = async (path: string): Promise<boolean> => {
  if (!isWorkspacePath(path)) return false;
  await rm(path, { recursive: true, force: true });
  return true;
};
