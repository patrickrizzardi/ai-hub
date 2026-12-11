import { repoGit } from '../git/repoGit';
import { fetchProject } from '../worktrees/fetch';
import { repoPath } from '../worktrees/paths';

/*
 * Whether the hub's repository holds a commit, fetching once when it does not. Null when it does;
 * otherwise the problem, worded for what was being read ("a fork's branch" is the usual cause).
 */
export const missingCommitProblem = async (
  userId: number,
  projectId: number,
  sha: string,
  readingWhat: string,
): Promise<string | null> => {
  const repoDir = repoPath(projectId);
  const held = async (): Promise<boolean> => {
    try {
      return (await repoGit.tipOf(repoDir, sha)) !== null;
    } catch {
      return false;
    }
  };
  if (await held()) return null;
  await fetchProject(userId, projectId);
  if (await held()) return null;
  return `The head commit is not in the hub's repository (a fork's branch, or a fetch that failed), so ${readingWhat} could not be read`;
};
