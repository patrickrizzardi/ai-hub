import { stat } from 'node:fs/promises';
import Project from '../../database/models/Project';
import Worktree from '../../database/models/Worktree';
import { liveWorktreeStatuses } from '../../../shared/validation/Worktree';
import { isRepoPath, isWorktreePath, repoPath } from '../worktrees/paths';
import { isBeingRemoved } from '../worktrees/store';
import { byOwnerThenId } from './access';
import type { PlaceRoot } from './access';
import { EditorError } from './errors';

/*
 * Where a project's editor runs (docs/editor.md): the project's live worktrees as roots, and the
 * hub repository they are all checked out of. Only this reads the worktree rows for an editor.
 */

const LIVE: ReadonlyArray<string> = liveWorktreeStatuses;

export interface Place {
  gitDir: string;
  // the roots whose folders are there, the owner's own first, then by id; never empty
  roots: ReadonlyArray<PlaceRoot>;
}

const isDirectory = async (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

// A live worktree, with no removal under way or begun, as a root.
export const rootOf = (row: Worktree): PlaceRoot => ({
  worktreeId: row.id,
  path: row.path,
  branch: row.branch,
  ownerWorktree: row.kind === 'owner',
});

export const isLiveRow = (row: Worktree): boolean =>
  LIVE.includes(row.status) && row.removalReason === null && !isBeingRemoved(row.id);

/*
 * The place of the user's project `projectId`: every live worktree of it (a live status, no removal
 * under way or begun) whose folder is under WORKTREES_ROOT and there, and the project's hub
 * repository, which must be there too. A worktree whose folder is gone is left out (the hub's
 * worktree clean-up deals with it); a project with none left is a conflict, since an editor has
 * nothing to open. A project that is not the user's answers as one that does not exist.
 * O(w) time and memory in the project's worktrees.
 */
export const placeOfProject = async (userId: number, projectId: number): Promise<Place> => {
  const project = await Project.findOne({ where: { id: projectId, userId }, attributes: ['id'] });
  if (project === null) throw new EditorError('No such project', 'notFound');
  const gitDir = repoPath(projectId);
  if (!isRepoPath(gitDir) || !(await isDirectory(gitDir))) {
    throw new EditorError("This project's repository is not there", 'conflict');
  }
  const rows = (await Worktree.findAll({ where: { userId, projectId } })).filter(isLiveRow);
  const there = await Promise.all(
    rows.map(async (row) => isWorktreePath(row.path) && (await isDirectory(row.path))),
  );
  const roots = rows
    .filter((_, at) => there[at] === true)
    .map(rootOf)
    .sort(byOwnerThenId);
  if (roots.length === 0) {
    throw new EditorError(
      'This project has no worktree to open; make one first (a worktree whose folder is gone is left to the hub clean-up)',
      'conflict',
    );
  }
  return { gitDir, roots };
};
