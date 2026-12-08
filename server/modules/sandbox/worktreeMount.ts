import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isWorktreePath } from '../worktrees/paths';

export const SANDBOX_WORKTREE = '/work/repo';

export const sandboxCwdOf = (cwd: string): string => (isWorktreePath(cwd) ? SANDBOX_WORKTREE : cwd);

export const hubPathOf = (cwd: string, path: string): string => {
  if (!isAbsolute(path) || !isWorktreePath(cwd)) return path;
  const normalised = resolve(path);
  if (normalised === SANDBOX_WORKTREE) return cwd;
  if (!normalised.startsWith(`${SANDBOX_WORKTREE}${sep}`)) return path;
  return join(cwd, relative(SANDBOX_WORKTREE, normalised));
};

export const sandboxPathOf = (cwd: string, path: string): string => {
  if (!isWorktreePath(cwd)) return path;
  const normalised = resolve(path);
  if (normalised === cwd) return SANDBOX_WORKTREE;
  if (!normalised.startsWith(`${cwd}${sep}`)) return path;
  return join(SANDBOX_WORKTREE, relative(cwd, normalised));
};
