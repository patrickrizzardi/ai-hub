import type Worktree from '../../database/models/Worktree';
import type { GitChangeFields } from '../../../shared/validation/LibraryChange';
import { WorktreeError } from './errors';
import { readPull } from './github';
import type { PullSummary } from './github';
import { pickPull, pullOfWorktree } from './pull';

// The pull request a merge request names: by its number when the request carries one (a branch may
// have one open pull request per base, so the branch alone does not say which), and only while it
// still has the worktree's branch as its head. A request filed with no number is picked by its
// base; with neither, several open pull requests are refused, never guessed between.
export const pullToMerge = async (
  token: string,
  slug: string,
  row: Worktree,
  fields: GitChangeFields,
): Promise<PullSummary | null> => {
  if (fields.prNumber === null) {
    const pick = await pickPull(token, slug, { branch: row.branch, row }, fields.base ?? undefined);
    if (pick.kind === 'found') return pick.pull;
    if (pick.kind === 'ambiguous') {
      const numbers = pick.open.map((pull) => `#${pull.number} into ${pull.baseRef}`).join(', ');
      throw new WorktreeError(
        `The branch ${row.branch} has several open pull requests (${numbers}) and the merge request names none of them, so nothing was merged. Ask again.`,
      );
    }
    // no open one into the asked base: a merge that already landed leaves the merged one to find
    return pullOfWorktree(token, slug, row);
  }
  const pull = await readPull(token, slug, fields.prNumber);
  if (pull.headRef !== row.branch) {
    throw new WorktreeError(
      `Pull request #${pull.number} no longer has the branch ${row.branch} as its head, so it was not merged. Ask again.`,
    );
  }
  return pull;
};
