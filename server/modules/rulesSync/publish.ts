import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import RuleSyncProject from '../../database/models/RuleSyncProject';
import { waitsForOwner } from '../../../shared/validation/Project';
import { GithubError, githubApi } from '../github/client';
import { messageQuoting } from '../quotedText';
import type { FileChange } from '../git/hubRepo';
import { repoGit } from '../git/repoGit';
import { proposeChange } from '../library/changes';
import { HUB_IDENTITY } from '../worktrees/lifecycle';
import { mergeBranchHeld, requestFields } from '../worktrees/gated';
import { ownPull, readPull } from '../worktrees/github';
import { repoPath } from '../worktrees/paths';
import { WorktreeError } from '../worktrees/errors';
import { gitTokenOf } from '../worktrees/project';
import type { RepoProject } from '../worktrees/project';
import { rulesSyncBody, rulesSyncBranchName } from './syncPullRequest';

/*
 * How the rules sync gets its changes into the repository (sync.ts decides what they are).
 *
 * A project on GitHub: the changes are one commit on a branch `hub/rules-sync-<unix ms>` pushed
 * (never forced) to GitHub, and a pull request from it into GitHub's default branch, which the
 * owner merges there (the base branch's own rules apply). The project's open branch and pull request
 * number are kept (ruleSyncProjects). While that pull request is open, later changes are one more
 * commit on its tip, so several saves land in one pull request; once it is merged or closed, or
 * there is none, the next change starts a new branch from the default branch's tip.
 *
 * A project with no GitHub repository: the same, with the hub repository in GitHub's place. The
 * changes are one commit on a branch `hub/rules-sync-<unix ms>` of the hub repository, and a request
 * to merge it into the default branch, which is the request any merge into the base branch is: the
 * project's merge switch (shared/validation/Project.ts waitsForOwner) decides whether it runs at
 * once or waits in the owner's Inbox as a git request (worktrees/gated.ts localMerge with no
 * worktree, mergeBranchHeld). The branch is kept (ruleSyncProjects, prNumber null) while its request
 * waits; later changes are one more commit on its tip and replace the request (an earlier request of
 * the hub's, for the same branch, is replaced like an agent's); once it is merged, or the owner
 * rejected the request, the next change starts a new branch from the default branch's tip.
 *
 * A project given a GitHub repository that is still empty keeps its default branch in the hub
 * repository until the first push (project.ts unpublishedDefault); its changes are committed straight
 * onto it (commitToDefault), moved only while it is still where the pass read it.
 *
 * Every commit is by the hub (HUB_IDENTITY): GitHub refuses a push whose commits carry the owner's
 * private email (GH007).
 */

export interface SyncBase {
  // the default branch's name and tip as the hub repository has them
  branch: string;
  tip: string;
  // true: GitHub's default branch (changes go by pull request); false: the hub repository's own
  // (a project with no GitHub repository, or one whose default branch is not published yet)
  onGithub: boolean;
}

export interface OpenBranch {
  branch: string;
  tip: string;
  prNumber: number | null;
}

const COMMIT_SUBJECT = 'chore(rules): sync project rules from the hub';

// Whether the stored branch's pull request is still open, and its number as GitHub has it (null while
// it was never made: the branch was pushed, then the pull request failed).
const pullState = async (
  token: string,
  slug: string,
  stored: RuleSyncProject,
): Promise<{ open: boolean; prNumber: number | null }> => {
  try {
    const pull =
      stored.prNumber === null
        ? await ownPull(token, slug, stored.branch, null)
        : await readPull(token, slug, stored.prNumber);
    if (pull === null) return { open: true, prNumber: null };
    return {
      open: pull.state === 'open' && !pull.merged && pull.headRef === stored.branch,
      prNumber: pull.number,
    };
  } catch (error) {
    if (!(error instanceof GithubError && error.kind === 'notFound')) throw error;
    return { open: false, prNumber: stored.prNumber };
  }
};

// The decision on the merge request filed for `branch` in a project, its newest one; null when none
// was filed (a pass that stopped between the commit and the request).
const requestStatusOf = async (project: RepoProject, branch: string): Promise<string | null> => {
  const [row] = await sequelize.query<{ status: string }>(
    `SELECT "status" FROM "libraryChanges"
     WHERE "userId" = :userId AND "kind" = 'git' AND "proposed"->>'action' = 'localMerge'
       AND ("proposed"->>'projectId')::bigint = :projectId AND "proposed"->>'branch' = :branch
     ORDER BY "id" DESC LIMIT 1`,
    {
      replacements: { userId: project.userId, projectId: project.id, branch },
      type: QueryTypes.SELECT,
    },
  );
  return row?.status ?? null;
};

/*
 * The branch of a project with no GitHub repository that its earlier changes are waiting on, or null
 * when there is none (the stored row is then taken away): gone, merged into the default branch, or
 * its request rejected (the branch is then deleted, while it is still where it was). One whose
 * request is pending, or was never filed, is still open: the next change goes on its tip, and files
 * the request again. O(1) git runs and one query.
 */
const openLocalBranch = async (
  project: RepoProject,
  stored: RuleSyncProject,
  base: SyncBase,
): Promise<OpenBranch | null> => {
  const repoDir = repoPath(project.id);
  const tip = await repoGit.tipOf(repoDir, `refs/heads/${stored.branch}`);
  if (tip !== null) {
    const merged = await repoGit.isAncestor(repoDir, tip, base.tip);
    const status = merged ? null : await requestStatusOf(project, stored.branch);
    if (!merged && (status === null || status === 'pending')) {
      return { branch: stored.branch, tip, prNumber: null };
    }
    await repoGit.deleteBranchAt(repoDir, stored.branch, tip);
  }
  await stored.destroy();
  return null;
};

// The branch and pull request a project's earlier changes are waiting on, or null when there is
// none still open (the stored row is then taken away). Reads GitHub for the pull request's state; a
// project with no GitHub repository, its own branch and request.
export const openSyncBranch = async (
  project: RepoProject,
  base: SyncBase,
): Promise<OpenBranch | null> => {
  const stored = await RuleSyncProject.findByPk(project.id);
  if (stored === null) return null;
  if (project.github === null) return openLocalBranch(project, stored, base);
  const { slug } = project.github;
  const token = await gitTokenOf(project.userId);
  const state = await pullState(token, slug, stored);
  const tip = state.open ? await repoGit.remoteTip(repoPath(project.id), stored.branch) : null;
  if (tip === null) {
    await stored.destroy();
    return null;
  }
  return { branch: stored.branch, tip, prNumber: state.prNumber };
};

const messageOf = (changes: ReadonlyArray<FileChange>): string =>
  `${COMMIT_SUBJECT}\n\n${changes
    .map(({ path, text }) => `${text === null ? 'delete' : 'write'} ${path}`)
    .join('\n')}\n`;

const changedOnBranch = async (
  repoDir: string,
  base: SyncBase,
  commit: string,
): Promise<ReadonlyArray<string>> => {
  const branchPoint = await repoGit.mergeBase(repoDir, base.tip, commit);
  if (branchPoint === null) {
    throw new Error(`Rules sync commit ${commit} shares no history with ${base.branch}`);
  }
  return (await repoGit.changedPaths(repoDir, branchPoint, commit)).paths;
};

export type Published = 'sent';

/*
 * Sends `changes` (never empty) to a project on GitHub: a commit on the open branch's tip, or on a
 * new branch from the default tip, pushed; then the pull request made if there is none, and its
 * body brought up to date. A push GitHub rejects, or a GitHub refusal, is thrown (a WorktreeError
 * for the push) and logged by the caller, and leaves nothing recorded, so the next pass sends the
 * same changes again. O(changes) git runs.
 */
export const publishToGithub = async (
  project: RepoProject,
  base: SyncBase,
  open: OpenBranch | null,
  changes: Array<FileChange>,
): Promise<Published> => {
  if (project.github === null) throw new Error('publishToGithub needs a project on GitHub');
  const { slug } = project.github;
  const repoDir = repoPath(project.id);
  const token = await gitTokenOf(project.userId);
  const commit = await repoGit.commitChanges(repoDir, {
    parent: open?.tip ?? base.tip,
    changes,
    by: HUB_IDENTITY,
    message: messageOf(changes),
  });
  const branch = open?.branch ?? rulesSyncBranchName(Date.now());
  const pushed = await repoGit.push(repoDir, { slug, token, sha: commit, branch });
  if (pushed.state === 'rejected') {
    const { message, quote } = messageQuoting(`GitHub rejected ${branch}: `, pushed.reason);
    throw new WorktreeError(message, quote);
  }
  await RuleSyncProject.upsert({
    projectId: project.id,
    userId: project.userId,
    branch,
    prNumber: open?.prNumber ?? null,
  });
  const body = rulesSyncBody(await changedOnBranch(repoDir, base, commit));
  let number = open?.prNumber ?? null;
  if (number === null) {
    const created = await githubApi.request<{ number: number }>(
      token,
      'POST',
      `/repos/${slug}/pulls`,
      {
        title: `[${base.branch}] ${COMMIT_SUBJECT}`,
        head: branch,
        base: base.branch,
        body,
      },
    );
    ({ number } = created);
    await RuleSyncProject.update({ prNumber: number }, { where: { projectId: project.id } });
  } else {
    await githubApi.request(token, 'PATCH', `/repos/${slug}/pulls/${number}`, { body });
  }
  // read back from GitHub: the pull request is open, from our branch, into the default branch
  const pull = await readPull(token, slug, number);
  if (pull.state !== 'open' || pull.headRef !== branch || pull.baseRef !== base.branch) {
    throw new Error(
      `Rules sync of project ${project.id}: pull request #${number} is not the open ${branch} into ${base.branch}`,
    );
  }
  return 'sent';
};

// Takes back the move of a rules-sync branch to `commit` (a new branch is deleted, an open one put
// back to `from`), only while the branch is still at `commit`; a failure is logged, since the
// error being rethrown is the one that matters.
const undoBranchMove = async (
  project: RepoProject,
  { branch, commit, from }: { branch: string; commit: string; from: string | null },
): Promise<void> => {
  const repoDir = repoPath(project.id);
  try {
    if (from === null) {
      await repoGit.deleteBranchAt(repoDir, branch, commit);
      await RuleSyncProject.destroy({ where: { projectId: project.id } });
    } else {
      await repoGit.advanceBranch(repoDir, branch, from, commit);
    }
  } catch (undoError) {
    console.warn(`Rules sync of project ${project.id}: could not take back ${branch}`, undoError);
  }
};

export type Requested = 'requested' | 'merged' | 'deferred';

/*
 * Sends `changes` (never empty) to a project with no GitHub repository: a commit on the open branch's
 * tip, or on a new branch from the default tip, and then the request to merge it. With the
 * project's merge switch on, the request waits in the owner's Inbox ('requested'; the branch's
 * earlier request is replaced); with it off the merge runs now, as git_merge's does ('merged', the
 * default branch has the changes). The pass's lock is held, so the merge runs through
 * mergeBranchHeld, the code the approval runs. A branch that moved or exists already leaves nothing
 * recorded ('deferred'): the next pass sends the same changes again. O(changes) git runs.
 */
export const publishToHubRepo = async (
  project: RepoProject,
  base: SyncBase,
  open: OpenBranch | null,
  changes: Array<FileChange>,
): Promise<Requested> => {
  const repoDir = repoPath(project.id);
  const commit = await repoGit.commitChanges(repoDir, {
    parent: open?.tip ?? base.tip,
    changes,
    by: HUB_IDENTITY,
    message: messageOf(changes),
  });
  const branch = open?.branch ?? rulesSyncBranchName(Date.now());
  const moved =
    open === null
      ? await repoGit.createBranch(repoDir, branch, commit)
      : await repoGit.advanceBranch(repoDir, branch, commit, open.tip);
  if (!moved) {
    console.warn(
      `Rules sync of project ${project.id}: the branch ${branch} moved; retrying next pass`,
    );
    return 'deferred';
  }
  try {
    await RuleSyncProject.upsert({
      projectId: project.id,
      userId: project.userId,
      branch,
      prNumber: null,
    });
    const paths = await changedOnBranch(repoDir, base, commit);
    const fields = requestFields(project, 'localMerge', {
      name: `Merge ${branch} into ${base.branch} in ${project.name}`,
      branch,
      commit,
      base: base.branch,
      detail: `Merges the hub's project rules sync, up to ${commit.slice(0, 7)}, into ${base.branch} in the hub's repository for ${project.name} (a fast-forward when it can, else a merge commit), then moves the project's shared folder to it. Changed files: ${paths.join(', ')}. If the branch has moved on by the time this is approved, the approval is refused and the request stays pending; the next rule save replaces it.`,
    });
    if (!waitsForOwner(project.gitApprovals, fields)) {
      await mergeBranchHeld(project, fields);
      // the branch is merged and gone: nothing waits on it
      await RuleSyncProject.destroy({ where: { projectId: project.id } });
      return 'merged';
    }
    await proposeChange(
      { userId: project.userId, agentId: null, sessionId: null },
      {
        kind: 'git',
        targetId: null,
        reason: `The hub asks to merge the project rules it syncs from the hub (${paths.length} ${paths.length === 1 ? 'file' : 'files'}) into ${base.branch}.`,
        fields,
      },
    );
    return 'requested';
  } catch (error) {
    // the pass is one unit: what was sent is taken back, so the next pass sends the same changes again
    await undoBranchMove(project, { branch, commit, from: open?.tip ?? null });
    throw error;
  }
};

/*
 * Commits `changes` (never empty) straight onto the hub repository's default branch of a project
 * given a GitHub repository whose default branch is not published yet, moved only while it is still
 * at the tip the pass read. False when it
 * had moved on: nothing is changed, and the next pass reads the new tip.
 */
export const commitToDefault = async (
  project: RepoProject,
  base: SyncBase,
  changes: Array<FileChange>,
): Promise<boolean> => {
  const repoDir = repoPath(project.id);
  const commit = await repoGit.commitChanges(repoDir, {
    parent: base.tip,
    changes,
    by: HUB_IDENTITY,
    message: messageOf(changes),
  });
  return repoGit.advanceBranch(repoDir, base.branch, commit, base.tip);
};
