import type Worktree from '../../database/models/Worktree';
import type { GitChangeFields } from '../../../shared/validation/LibraryChange';
import { shortSha as short } from '../git/git';
import { GithubError, githubApi } from '../github/client';
import { WorktreeError } from './errors';
import { branchPath, isProtectedBranch, readPull, remoteBranchTip, repoInfo } from './github';
import type { GitActionDone } from './gated';
import type { GitProject } from './project';
import { pullToMerge } from './pullToMerge';
import type { ReconcileGithub, ReconciledPull } from './reconcilePulls';

// Why GitHub did not do something, in the hub's words: GitHub's own text is not quoted here, since
// this line reaches the agent inside an answer, outside the fence.
export const githubFailure = (error: unknown): string =>
  error instanceof GithubError ? `GitHub answered ${error.status}` : 'GitHub could not be asked';

const keptAsDefaultOrProtected = async (
  token: string,
  slug: string,
  branch: string,
): Promise<string | null> => {
  try {
    const { defaultBranch } = await repoInfo(token, slug);
    if (branch === defaultBranch) return "it is the repository's default branch";
    if (await isProtectedBranch(token, slug, branch)) return 'it is protected on GitHub';
    return null;
  } catch (error) {
    return `whether it is the default or a protected branch could not be read (${githubFailure(error)})`;
  }
};

/*
 * Deletes a merged pull request's branch on GitHub, only while it is still at the merged head:
 * a branch that has moved on since (someone pushed to it after the merge) is kept, since deleting
 * it would throw that work away. A 404 on the delete counts as gone only once GitHub confirms the
 * ref is not there.
 */
export const deleteRemoteBranch = async (
  token: string,
  project: GitProject,
  branch: string,
  mergedHead: string,
): Promise<string> => {
  const tip = await remoteBranchTip(token, project.slug, branch).catch((error: unknown) => ({
    unread: githubFailure(error),
  }));
  if (typeof tip === 'object' && tip !== null) {
    return `The branch ${branch} was kept on GitHub: its commit could not be read (${tip.unread}).`;
  }
  if (tip === null) return `The branch ${branch} was already gone on GitHub.`;
  const kept = await keptAsDefaultOrProtected(token, project.slug, branch);
  if (kept !== null) return `The branch ${branch} was kept on GitHub: ${kept}.`;
  if (tip !== mergedHead) {
    return `The branch ${branch} was kept on GitHub: it has moved on to ${short(tip)} since the merged head ${short(mergedHead)}.`;
  }
  try {
    await githubApi.request(
      token,
      'DELETE',
      `/repos/${project.slug}/git/refs/heads/${branchPath(branch)}`,
    );
    return `The branch ${branch} was deleted on GitHub.`;
  } catch (error) {
    if (error instanceof GithubError && (error.kind === 'notFound' || error.status === 422)) {
      const gone = await remoteBranchTip(token, project.slug, branch).then(
        (now) => now === null,
        () => false,
      );
      if (gone) return `The branch ${branch} was already gone on GitHub.`;
    }
    return `The branch ${branch} could not be deleted on GitHub (${githubFailure(error)}).`;
  }
};

// A merge asked for a worktree removed since: done only if this merge happened (the worktree went
// as merged with the pull request asked about, or GitHub says that pull request is merged); removed
// for any other reason, or merged through another pull request, it is not this merge.
export const mergeOfRemoved = async (
  row: Worktree,
  fields: GitChangeFields,
  { token, slug }: { token: string; slug: string },
): Promise<GitActionDone> => {
  const asked = fields.prNumber === null ? null : await readPull(token, slug, fields.prNumber);
  const mergedThis =
    row.status === 'merged' && (fields.prNumber === null || row.prNumber === fields.prNumber);
  if (!mergedThis && asked?.merged !== true) {
    throw new WorktreeError(
      'The worktree was removed, and its pull request is not merged; nothing was done.',
    );
  }
  const number = fields.prNumber ?? row.prNumber ?? 0;
  return { targetId: number, text: `Pull request #${number} is merged and its worktree removed.` };
};

// The pull request still the one asked about: the same number, into the same base.
export const assertSamePull = (pull: ReconciledPull, fields: GitChangeFields): void => {
  if (fields.prNumber !== null && pull.number !== fields.prNumber) {
    throw new WorktreeError(
      `The branch's pull request is now #${pull.number}, not #${fields.prNumber} that the merge was asked for; nothing was merged. Ask again.`,
    );
  }
  if (fields.base !== null && pull.baseRef !== fields.base) {
    throw new WorktreeError(
      `Pull request #${pull.number} now merges into ${pull.baseRef}, not ${fields.base} as asked; nothing was merged. Ask again.`,
    );
  }
};

export const pullOfRequest = async (
  github: ReconcileGithub,
  row: Worktree | null,
  fields: GitChangeFields,
): Promise<ReconciledPull | null> => {
  const { token } = github;
  const { slug } = github.project;
  if (row !== null) return pullToMerge(github, row, fields);
  if (fields.prNumber === null) {
    throw new Error('A pr merge with no worktree names its pull request');
  }
  const pull = await readPull(token, slug, fields.prNumber);
  if (fields.branch !== null && pull.headRef !== fields.branch) {
    throw new WorktreeError(
      `Pull request #${pull.number} no longer has the branch ${fields.branch} as its head, so it was not merged. Ask again.`,
    );
  }
  return pull;
};

export const assertMergeable = (pull: ReconciledPull, fields: GitChangeFields): void => {
  if (pull.state !== 'open') {
    throw new WorktreeError(`Pull request #${pull.number} is closed, so it cannot be merged.`);
  }
  if (pull.draft) {
    throw new WorktreeError(
      `Pull request #${pull.number} is a draft, so it was not merged. Take it out of draft (pr_update readyForReview) when its work is done.`,
    );
  }
  if (fields.commit !== null && pull.headSha !== fields.commit) {
    throw new WorktreeError(
      `Pull request #${pull.number} has moved on from ${short(fields.commit)} to ${short(pull.headSha)} since the merge was asked for, so it was not merged. Ask again.`,
    );
  }
};
