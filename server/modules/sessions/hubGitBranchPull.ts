import { HubToolError } from '../claude/tools/contract';
import { isBranchName } from '../../../shared/validation/Worktree';
import { githubApi } from '../github/client';
import { assertOpenableHead } from '../worktrees/pullOpen';
import { requestFields } from '../worktrees/gated';
import { remoteBranchTip, repoInfo } from '../worktrees/github';
import type { GitProject } from '../worktrees/project';
import { pickPull } from '../worktrees/pull';
import { liveWorktreeOnBranch } from '../worktrees/store';
import { pullLine, short } from './hubGitContext';
import { pullMarkedReady } from './pullReadyListener';
import type { Fence, GitContext } from './hubGitContext';
import { notReadyNote } from '../autoMerge/notReadyNote';

/*
 * The two parts of the pull request ops (hubGitHub.ts) that reach past the session's own worktree
 * or past GitHub's REST API: opening a pull request for a branch the session holds no worktree on,
 * and taking a draft out of draft.
 */

/*
 * pr_create for a branch named in the call and not held by this session's own worktree: pushed to
 * the project's repository on GitHub, never its default or a protected branch, opened at the
 * commit GitHub has for it now. The base is left to the worktree that holds the branch in the
 * project (any session's), else the repository's default branch.
 */
export const openForBranch = async (
  ctx: GitContext,
  { token, project, branch }: { token: string; project: GitProject; branch: string },
  input: {
    title: string;
    body: string;
    base: string | undefined;
    draft: boolean | undefined;
    reason: string | undefined;
    fence: Fence;
  },
): Promise<string> => {
  const { userId, sessionId, proposerReason, gated, scrubOut } = ctx;
  const { title, body, base, draft, reason, fence } = input;
  await assertOpenableHead(token, project, branch);
  const tip = await remoteBranchTip(token, project.slug, branch);
  if (tip === null) {
    throw new HubToolError(
      `The branch ${branch} is not on GitHub: push it first (git_push, from the worktree that holds it); a pull request is opened from the branch on GitHub.`,
    );
  }
  const into =
    base ??
    (await liveWorktreeOnBranch(userId, project.id, branch))?.baseBranch ??
    (await repoInfo(token, project.slug)).defaultBranch;
  if (!isBranchName(into)) throw new HubToolError(`${into} is not a branch name.`);
  // one open pull request per base: another base's does not count as this one
  const already = await pickPull(token, project.slug, { branch, row: null }, into);
  if (already.kind === 'found') {
    return `The branch ${branch} already has an open pull request into ${fence(into)}: ${pullLine(already.pull, fence)}. Change it with pr_update.`;
  }
  const cleanTitle = await scrubOut(title);
  const fields = requestFields(project, 'prCreate', {
    name: `Open a pull request from ${branch} into ${into} in ${project.slug}`,
    branch,
    commit: tip,
    base: into,
    sessionId,
    title: cleanTitle,
    content: await scrubOut(body),
    draft: draft !== false,
    detail: `Opens a ${draft === false ? '' : 'draft '}pull request in github.com/${project.slug} from ${branch} (at ${short(tip)}, which no worktree of this session holds) into ${into}, titled "${cleanTitle}".`,
  });
  const answer = await gated(
    project,
    fields,
    proposerReason(reason, `The agent asks to open a pull request for ${branch}.`),
  );
  const note = await notReadyNote(userId, project, { token, baseRef: into });
  return note === '' ? answer : `${answer} ${note}`;
};

/*
 * Takes a draft pull request out of draft. GitHub's REST API cannot: only its GraphQL mutation
 * markPullRequestReadyForReview can, by the pull request's node id. GraphQL answers 200 with an
 * `errors` list when it refuses, so that is read as a refusal too.
 */
const markReadyForReview = async (
  token: string,
  slug: string,
  number: number,
  fence: Fence,
): Promise<void> => {
  const { node_id: pullRequestId } = await githubApi.request<{ node_id?: string }>(
    token,
    'GET',
    `/repos/${slug}/pulls/${number}`,
  );
  if (pullRequestId === undefined) {
    throw new HubToolError(`GitHub did not give an id for pull request #${number}.`);
  }
  const answer = await githubApi.request<{ errors?: Array<{ message?: string }> } | null>(
    token,
    'POST',
    '/graphql',
    {
      query:
        'mutation($pullRequestId: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $pullRequestId}) { pullRequest { isDraft } } }',
      variables: { pullRequestId },
    },
  );
  if ((answer?.errors ?? []).length > 0) {
    throw new HubToolError(
      `GitHub refused to mark pull request #${number} ready for review: ${fence((answer?.errors ?? []).map((error) => error.message ?? '?').join('; '))}`,
    );
  }
};

export const markReadyAndTell = async (
  by: { userId: number; project: GitProject; token: string },
  number: number,
  fence: Fence,
): Promise<void> => {
  await markReadyForReview(by.token, by.project.slug, number, fence);
  pullMarkedReady(by.userId, by.project.id, number);
};
