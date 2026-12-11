import type { GitChangeFields } from '../../../shared/validation/LibraryChange';
import { shortSha as short } from '../git/git';
import { githubApi } from '../github/client';
import { recordSessionPull } from '../sessionPulls/store';
import { WorktreeError } from './errors';
import { isProtectedBranch, remoteBranchTip, repoInfo } from './github';
import { gitProjectOf, gitTokenOf } from './project';
import type { GitProject } from './project';
import { pickPull } from './pull';

/*
 * Opening a pull request on GitHub, for the prCreate git action (gated.ts): the call that makes it,
 * and the whole action for a branch no worktree is asked about (pr_create's `branch`).
 */

interface CreatedPull {
  number: number;
  html_url?: string;
}

// The call that makes a pull request on GitHub: `head` into `base`.
export const createPull = async (
  token: string,
  project: GitProject,
  input: { head: string; base: string; title: string; body: string; draft: boolean },
): Promise<{ number: number; url: string }> => {
  const created = await githubApi.request<CreatedPull>(
    token,
    'POST',
    `/repos/${project.slug}/pulls`,
    input,
  );
  return {
    number: created.number,
    url: created.html_url ?? `https://github.com/${project.slug}/pull/${created.number}`,
  };
};

// The same, with the title, description and draft flag of a git request (the agents' pr_create).
export const openPull = async (
  token: string,
  project: GitProject,
  { head, base, fields }: { head: string; base: string; fields: GitChangeFields },
): Promise<{ number: number; url: string }> =>
  createPull(token, project, {
    head,
    base,
    title: fields.title ?? head,
    body: fields.content ?? '',
    draft: fields.draft === true,
  });

// Refuses a branch that is the default or protected on GitHub as the head of a pull request.
export const assertOpenableHead = async (
  token: string,
  project: GitProject,
  branch: string,
): Promise<void> => {
  const { defaultBranch } = await repoInfo(token, project.slug);
  if (branch === defaultBranch) {
    throw new WorktreeError(
      `${branch} is the repository's default branch: a pull request is never opened from it.`,
    );
  }
  if (await isProtectedBranch(token, project.slug, branch)) {
    throw new WorktreeError(
      `${branch} is protected on GitHub: a pull request is never opened from it.`,
    );
  }
};

/*
 * A pull request for a branch pushed to GitHub, with no worktree asked about: the project's own
 * repository only (project.slug), the branch still at the commit that was asked for, and never the
 * default or a protected branch as head. An open pull request the branch has already into the same
 * base is the answer, as for a worktree's.
 */
export const prCreateOfBranch = async (
  userId: number,
  fields: GitChangeFields,
): Promise<{ targetId: number; text: string }> => {
  const { branch } = fields;
  if (branch === null) throw new Error('A prCreate request names neither a worktree nor a branch');
  const project = await gitProjectOf(userId, fields.projectId);
  const token = await gitTokenOf(userId);
  await assertOpenableHead(token, project, branch);
  const tip = await remoteBranchTip(token, project.slug, branch);
  if (tip === null) {
    throw new WorktreeError(
      `The branch ${branch} is not on GitHub: it must be pushed before a pull request is opened from it.`,
    );
  }
  if (fields.commit !== null && tip !== fields.commit) {
    throw new WorktreeError(
      `The branch ${branch} on GitHub has moved on from ${short(fields.commit)} to ${short(tip)} since this was asked for, so it was not done. Ask again for the branch as it is now.`,
    );
  }
  const base = fields.base ?? '';
  // one open pull request per base: another base's does not count as this one
  const already = await pickPull(token, project.slug, { branch, row: null }, base);
  if (already.kind === 'found') {
    return {
      targetId: already.pull.number,
      text: `Opened pull request #${already.pull.number}: ${already.pull.url}`,
    };
  }
  const opened = await openPull(token, project, { head: branch, base, fields });
  await recordSessionPull({
    userId,
    projectId: project.id,
    prNumber: opened.number,
    sessionId: fields.sessionId,
  });
  return { targetId: opened.number, text: `Opened pull request #${opened.number}: ${opened.url}` };
};
