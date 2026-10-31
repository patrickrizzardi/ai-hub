import Account from '../../database/models/Account';
import Project from '../../database/models/Project';
import { LibraryError } from '../library/errors';

/*
 * Which of the user's Claude accounts a new session runs on: the account assigned to its project,
 * or the user's oldest account when the project has none or the session has no project (null). The
 * project must already be known to be the user's (projects/launch.ts); its foreign key keeps an
 * assigned account the same user's.
 */
export const resolveAccount = async (userId: number, projectId: number | null): Promise<number> => {
  const project =
    projectId === null ? null : await Project.findOne({ where: { id: projectId, userId } });
  const assigned = project?.accountId ?? null;
  if (assigned !== null) return assigned;
  const account = await Account.findOne({ where: { userId }, order: [['id', 'ASC']] });
  if (account === null) throw new LibraryError('You have no Claude account set up', 'notFound');
  return account.id;
};
