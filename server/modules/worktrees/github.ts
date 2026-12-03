import type { GitMergeMethod } from '../../../shared/validation/LibraryChange';
import { GithubError, githubApi } from '../github/client';

/*
 * The GitHub reads the worktree tools build on, each for the project's own repository (`slug`,
 * worktrees/project.ts): the repository's default branch and allowed merge methods, whether a
 * branch is protected, and the pull request a worktree's branch has. The shapes are GitHub's REST
 * answers, read field by field; anything missing reads as absent rather than failing.
 */

export interface RepoInfo {
  defaultBranch: string;
  mergeMethods: Array<GitMergeMethod>;
}

interface RepoAnswer {
  default_branch?: string;
  allow_merge_commit?: boolean;
  allow_squash_merge?: boolean;
  allow_rebase_merge?: boolean;
}

export const repoInfo = async (token: string, slug: string): Promise<RepoInfo> => {
  const repo = await githubApi.request<RepoAnswer>(token, 'GET', `/repos/${slug}`);
  const methods: Array<GitMergeMethod> = [];
  if (repo.allow_squash_merge !== false) methods.push('squash');
  if (repo.allow_merge_commit !== false) methods.push('merge');
  if (repo.allow_rebase_merge !== false) methods.push('rebase');
  return { defaultBranch: repo.default_branch ?? 'main', mergeMethods: methods };
};

// A branch name as a URL path: each part encoded, the slashes kept (checked live: GitHub answers
// both this and a fully encoded name for /branches and /git/ref).
export const branchPath = (branch: string): string =>
  branch.split('/').map(encodeURIComponent).join('/');

// Whether GitHub protects the branch; a branch that does not exist there is not protected.
export const isProtectedBranch = async (
  token: string,
  slug: string,
  branch: string,
): Promise<boolean> => {
  try {
    const answer = await githubApi.request<{ protected?: boolean }>(
      token,
      'GET',
      `/repos/${slug}/branches/${branchPath(branch)}`,
    );
    return answer.protected === true;
  } catch (error) {
    if (error instanceof GithubError && error.kind === 'notFound') return false;
    throw error;
  }
};

export interface PullSummary {
  number: number;
  state: 'open' | 'closed';
  merged: boolean;
  draft: boolean;
  title: string;
  body: string;
  url: string;
  headSha: string;
  headRef: string;
  baseRef: string;
  // null while GitHub is still working it out
  mergeable: boolean | null;
  mergeableState: string;
  // when GitHub made it, ISO text ('' when GitHub did not say)
  createdAt: string;
}

interface PullAnswer {
  number: number;
  state?: string;
  merged?: boolean;
  merged_at?: string | null;
  draft?: boolean;
  title?: string;
  body?: string | null;
  html_url?: string;
  head?: { sha?: string; ref?: string };
  base?: { ref?: string };
  mergeable?: boolean | null;
  mergeable_state?: string;
  created_at?: string;
}

export const pullOf = (answer: PullAnswer): PullSummary => ({
  number: answer.number,
  state: answer.state === 'closed' ? 'closed' : 'open',
  merged: answer.merged === true || (answer.merged_at ?? null) !== null,
  draft: answer.draft === true,
  title: answer.title ?? '',
  body: answer.body ?? '',
  url: answer.html_url ?? '',
  headSha: answer.head?.sha ?? '',
  headRef: answer.head?.ref ?? '',
  baseRef: answer.base?.ref ?? '',
  mergeable: answer.mergeable ?? null,
  mergeableState: answer.mergeable_state ?? 'unknown',
  createdAt: answer.created_at ?? '',
});

export const readPull = async (token: string, slug: string, number: number): Promise<PullSummary> =>
  pullOf(await githubApi.request<PullAnswer>(token, 'GET', `/repos/${slug}/pulls/${number}`));

/*
 * Every pull request GitHub has with this branch of this repository as its head, whatever its
 * state or base, newest first (one request, up to 100: a run of newer closed ones cannot push an
 * open one off the page in practice, and the open ones are what callers choose among). A branch
 * may have one open pull request per base branch.
 */
export const pullsOfHead = async (
  token: string,
  slug: string,
  branch: string,
): Promise<Array<PullSummary>> => {
  const [owner = ''] = slug.split('/');
  const found = await githubApi.request<Array<PullAnswer>>(
    token,
    'GET',
    `/repos/${slug}/pulls?state=all&per_page=100&head=${encodeURIComponent(`${owner}:${branch}`)}`,
  );
  return found.map(pullOf);
};

// The pull request a worktree row recorded, when it still has this branch as its head; else null.
export const recordedPull = async (
  token: string,
  slug: string,
  branch: string,
  recorded: number | null,
): Promise<PullSummary | null> => {
  if (recorded === null) return null;
  try {
    const pull = await readPull(token, slug, recorded);
    return pull.headRef === branch ? pull : null;
  } catch (error) {
    if (!(error instanceof GithubError && error.kind === 'notFound')) throw error;
    return null;
  }
};

/*
 * The pull request GitHub has with this branch of this repository as its head: the recorded one
 * when its head is still this branch, otherwise the newest open one, otherwise the newest closed
 * one. An open one comes first so a newer closed pull request of the same head branch (into
 * another base) cannot hide it. Null when there is none. With several open ones (one per base)
 * this picks the newest: callers that must choose by base use worktrees/pull.ts pickPull. Which
 * one belongs to a given worktree is worktrees/pull.ts's to decide: a branch name can be reused.
 */
export const ownPull = async (
  token: string,
  slug: string,
  branch: string,
  recorded: number | null,
): Promise<PullSummary | null> => {
  const own = await recordedPull(token, slug, branch, recorded);
  if (own !== null) return own;
  const found = await pullsOfHead(token, slug, branch);
  return found.find((pull) => pull.state !== 'closed') ?? found[0] ?? null;
};

// The commit a branch is at on GitHub, read now; null when GitHub has no such branch.
export const remoteBranchTip = async (
  token: string,
  slug: string,
  branch: string,
): Promise<string | null> => {
  try {
    const ref = await githubApi.request<{ object?: { sha?: string } }>(
      token,
      'GET',
      `/repos/${slug}/git/ref/heads/${branchPath(branch)}`,
    );
    return ref.object?.sha ?? '';
  } catch (error) {
    if (error instanceof GithubError && error.kind === 'notFound') return null;
    throw error;
  }
};
