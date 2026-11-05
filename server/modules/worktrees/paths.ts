import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { projectsRoot } from '../projects/workspace';

/*
 * Where sessions' worktrees live on disk. WORKTREES_ROOT (default /worktrees, a volume in
 * compose.yml) is its own place: not the hub's tree, not under HOME (the hub's, whose .claude a
 * sandbox reads), and not under PROJECTS_ROOT, so no agent, which sees its project's workspace (or
 * its own scratch folder) and nothing else under PROJECTS_ROOT, can reach a worktree or the
 * repositories behind them except its own, mounted for it (claude/confine.ts).
 *
 * A worktree is WORKTREES_ROOT/<uuid>, the uuid minted here; nothing an agent types becomes part of
 * a path. What mounts or deletes a worktree first asks isWorktreePath: the sandbox's mounts
 * (store.ts placeOf, claude/confine.ts), removeWorktree (lifecycle.ts) and the reconcile pass and
 * its sweep (reconcile.ts). Only a direct child of the root named by a uuid passes, never the root
 * itself, so a corrupted row can neither mount nor delete a directory elsewhere. The git tools
 * (sessions/hubGit*.ts) do not ask: they run the hub's git in the path of the session's live row,
 * which only createWorktree writes, from newWorktreePath.
 *
 * The repositories the worktrees are checked out of are the hub's, one bare repository per project:
 * WORKTREES_ROOT/.repos/<projectId>.git (git/repoGit.ts). isRepoPath admits only that shape.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REPOS_DIR = '.repos';
const REPO_NAME = /^[1-9][0-9]{0,18}\.git$/;

const within = (path: string, root: string): boolean =>
  path === root || path.startsWith(`${root}${sep}`);

// Read on every call, so a test can point it at a scratch directory. Refuses the filesystem root
// and any place under HOME or PROJECTS_ROOT (and either of those under it).
export const worktreesRoot = (): string => {
  const root = resolve(Bun.env['WORKTREES_ROOT'] ?? '/worktrees');
  if (dirname(root) === root) throw new Error('WORKTREES_ROOT must not be the filesystem root');
  const home = resolve(homedir());
  const projects = projectsRoot();
  if (within(root, home) || within(home, root)) {
    throw new Error('WORKTREES_ROOT must not be under HOME');
  }
  if (within(root, projects) || within(projects, root)) {
    throw new Error('WORKTREES_ROOT must not be under PROJECTS_ROOT');
  }
  return root;
};

export const newWorktreePath = (): string => join(worktreesRoot(), crypto.randomUUID());

// True only for a direct child of WORKTREES_ROOT named by a uuid, compared after resolving "." and
// ".." segments.
export const isWorktreePath = (path: string): boolean => {
  const resolved = resolve(path);
  return dirname(resolved) === worktreesRoot() && UUID.test(basename(resolved));
};

export const reposRoot = (): string => join(worktreesRoot(), REPOS_DIR);

export const repoPath = (projectId: number): string => {
  if (!Number.isSafeInteger(projectId) || projectId <= 0) {
    throw new Error('A repository belongs to a project id');
  }
  return join(reposRoot(), `${projectId}.git`);
};

// True only for a project's own repository under WORKTREES_ROOT/.repos.
export const isRepoPath = (path: string): boolean => {
  const resolved = resolve(path);
  return dirname(resolved) === reposRoot() && REPO_NAME.test(basename(resolved));
};
