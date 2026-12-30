import * as v from 'valibot';
import Project from '../../database/models/Project';
import User from '../../database/models/User';
import { OwnerWorktreeCreateSchema } from '../../../shared/validation/Worktree';
import type { WorktreeView } from '../../../shared/validation/Worktree';
import { LibraryError } from '../library/errors';
import { shownText } from './errors';
import { createOwnerWorktree } from './lifecycle';
import { repoProjectFrom } from './project';
import { viewWithDefault } from './store';
import { findOwned } from '../findOwned';

/*
 * The owner's new worktree of their own (POST /api/v1/projects/:id/worktrees), from the Editor's
 * "New worktree from <base>": made by lifecycle.ts createOwnerWorktree, under the project's lock,
 * answering its view. Another user's or a missing project answers 404; a refusal the worktrees
 * module writes to be shown (a base that does not exist, a project not converted yet, no GitHub
 * token, a GitHub that refused) answers 409 with its words.
 */
export const createByOwner = async (
  userId: number,
  projectId: number,
  body: unknown,
): Promise<WorktreeView> => {
  const { base } = v.parse(
    OwnerWorktreeCreateSchema,
    typeof body === 'object' && body !== null ? body : {},
  );
  const project = await findOwned(
    Project,
    { id: projectId, userId },
    () => new LibraryError('No such project', 'notFound'),
  );
  const owner = await User.findByPk(userId, { attributes: ['name'] });
  try {
    return await viewWithDefault(
      await createOwnerWorktree({
        userId,
        project: repoProjectFrom(project),
        ownerName: owner?.name ?? '',
        base,
      }),
    );
  } catch (error) {
    const shown = shownText(error);
    if (shown !== null) throw new LibraryError(shown, 'conflict');
    throw error;
  }
};
