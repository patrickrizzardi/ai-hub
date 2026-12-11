import { filesAt } from '../git/repoRead';
import { repoPath } from '../worktrees/paths';
import { missingCommitProblem } from './heldCommit';

export type BaseFilesFacts =
  | { kind: 'ok'; paths: Array<string>; symlinks: Array<string> }
  | { kind: 'unreadable'; problem: string };

const SYMLINK_MODE = '120000';

export const readBaseFiles = async (
  userId: number,
  projectId: number,
  sha: string,
): Promise<BaseFilesFacts> => {
  const missing = await missingCommitProblem(userId, projectId, sha, 'its file list');
  if (missing !== null) return { kind: 'unreadable', problem: missing };
  const listed = await filesAt(repoPath(projectId), sha);
  if (!listed.complete) {
    return {
      kind: 'unreadable',
      problem:
        "the repository's file list is too long to read whole, so the declared check-definition files could not be matched against it",
    };
  }
  return {
    kind: 'ok',
    paths: listed.entries.map((entry) => entry.name),
    symlinks: listed.entries
      .filter((entry) => entry.mode === SYMLINK_MODE)
      .map((entry) => entry.name),
  };
};
