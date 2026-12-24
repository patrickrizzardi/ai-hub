import * as v from 'valibot';
import type Worktree from '../../database/models/Worktree';
import { WorktreeOpenPullSchema } from '../../../shared/validation/Worktree';
import type {
  WorktreePublishView,
  WorktreePullRequestResult,
  WorktreePushResult,
} from '../../../shared/validation/Worktree';
import { shortSha as short } from '../git/git';
import { repoGit } from '../git/repoGit';
import { LibraryError } from '../library/errors';
import { shownText } from './errors';
import { assertPushable } from './gated';
import { workable } from './ownerChanges';
import { withProjectLock } from './lock';
import { repoPath } from './paths';
import { reconcilePullOf } from './reconcilePulls';
import { assertOpenableHead, createPull } from './pullOpen';
import {
  asGithub,
  baseRefOf,
  branchRefOf,
  branchRefsOfProject,
  gitTokenOf,
  repoProjectOf,
  unpublishedDefault,
} from './project';
import type { GitProject } from './project';
import { publishWorktree } from './store';

/*
 * The owner's own push and pull request from the Editor's hub bar (shared/validation/Worktree.ts
 * has the routes and their shapes): where their worktree's branch stands against GitHub, a push of
 * it, and a pull request from it. The editor's sandbox mounts the repository read-only
 * (docs/editor.md), so these are the only way the owner publishes what they committed.
 *
 * Only the user's own worktree of kind owner (ownerWorktree below: 404 for another user's, 409 for
 * an agent's), and no approval: the owner is the approver. The push is the agents' own (repoGit.push,
 * never forced, with the stored GitHub token) under the project's lock, and refuses what theirs
 * refuses: the default branch, a protected one, a project with no GitHub repository. Every refusal
 * the worktrees module writes to be shown (worktrees/errors.ts) answers 409 with its words.
 */

const notOnGithubForOwner = (name: string): string =>
  `The project ${name} has no GitHub repository: its branches live only in the hub's own repository, so there is nothing to push and no pull request to open. Give the project a GitHub repository first.`;

// The user's own live worktree of kind owner; 404 for another user's or a missing one, 409 for an
// agent's (it pushes its own through its git tools) or one that cannot be worked in now.
const ownerWorktree = async (userId: number, id: number): Promise<Worktree> => {
  const row = await workable(userId, id);
  if (row.kind !== 'owner') {
    throw new LibraryError(
      "That is an agent's worktree: the agent pushes it with its own git tools.",
      'conflict',
    );
  }
  return row;
};

// A refusal written to be shown becomes the 409 the route answers; anything else is a bug.
const asRefusal = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    const shown = shownText(error);
    if (shown !== null && !(error instanceof LibraryError)) {
      throw new LibraryError(shown, 'conflict');
    }
    throw error;
  }
};

// The project as GitHub's: refuses one with no GitHub repository, in the owner's words.
const githubProjectOf = async (row: Worktree): Promise<GitProject> => {
  const project = await repoProjectOf(row.userId, row.projectId);
  if (project.github === null) {
    throw new LibraryError(notOnGithubForOwner(project.name), 'conflict');
  }
  return asGithub(project);
};

const headOf = async (row: Worktree): Promise<string> => {
  const { head } = await repoGit.status(repoPath(row.projectId), row.path);
  if (head === null) {
    throw new LibraryError(`The branch ${row.branch} has no commit yet.`, 'conflict');
  }
  return head;
};

/*
 * Where the worktree's branch stands against GitHub: no network, a few local git reads (O(commits
 * beyond the base) time, O(1) space).
 */
export const publishView = async (row: Worktree): Promise<WorktreePublishView> => {
  const repoDir = repoPath(row.projectId);
  const project = await branchRefsOfProject(row.projectId);
  if (project === null) throw new LibraryError('No such project', 'notFound');
  const { head } = await repoGit.status(repoDir, row.path);
  const keep = [
    await baseRefOf(project, row.baseBranch),
    // with no GitHub repository the commits count against the base alone
    ...(project.github === null ? [] : [branchRefOf(project, row.branch)]),
  ];
  const latest = head === null ? [] : await repoGit.log(repoDir, row.path, 1);
  return {
    worktreeId: row.id,
    branch: row.branch,
    baseBranch: row.baseBranch,
    github: project.github !== null,
    head,
    unpushed: head === null ? 0 : await repoGit.countNotIn(repoDir, head, keep),
    onGithub:
      project.github !== null &&
      head !== null &&
      (await repoGit.remoteTip(repoDir, row.branch)) === head,
    latestSubject: latest[0]?.subject ?? null,
    pullRequest:
      project.github === null || row.prNumber === null
        ? null
        : {
            number: row.prNumber,
            url: `https://github.com/${project.github.slug}/pull/${row.prNumber}`,
          },
  };
};

export const publishOf = async (userId: number, id: number): Promise<WorktreePublishView> =>
  publishView(await ownerWorktree(userId, id));

export const pushByOwner = async (userId: number, id: number): Promise<WorktreePushResult> =>
  asRefusal(async () => {
    const asked = await ownerWorktree(userId, id);
    const project = await githubProjectOf(asked);
    const token = await gitTokenOf(userId);
    await assertPushable(token, project, asked.branch);
    return withProjectLock(asked.projectId, async () => {
      const row = await ownerWorktree(userId, id);
      const head = await headOf(row);
      // GitHub's own default branch is published first by an agent's push (gated.ts publishDefault),
      // which an owner's push does not do: a branch pushed to a still-empty repository would become
      // its default
      if ((await unpublishedDefault(project)) !== null) {
        throw new LibraryError(
          `The default branch of ${project.slug} is not on GitHub yet, so nothing was pushed. An agent's git_push publishes it first.`,
          'conflict',
        );
      }
      const result = await repoGit.push(repoPath(row.projectId), {
        slug: project.slug,
        token,
        sha: head,
        branch: row.branch,
      });
      if (result.state === 'rejected') {
        throw new LibraryError(
          result.diverged
            ? `GitHub refused the push of ${row.branch}: the branch on GitHub has commits yours lacks (${result.reason}). Nothing was pushed; the hub never force-pushes.`
            : `GitHub refused the push of ${row.branch} (${result.reason}). Nothing was pushed.`,
          'conflict',
        );
      }
      await row.update({ pushedSha: head });
      publishWorktree(row);
      return { outcome: result.state, sha: head, publish: await publishView(row) };
    });
  });

export const openPullByOwner = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<{ result: WorktreePullRequestResult; created: boolean }> =>
  asRefusal(async () => {
    const input = v.parse(WorktreeOpenPullSchema, body);
    const row = await ownerWorktree(userId, id);
    const project = await githubProjectOf(row);
    const token = await gitTokenOf(userId);
    const head = await headOf(row);
    if ((await repoGit.remoteTip(repoPath(row.projectId), row.branch)) !== head) {
      throw new LibraryError(
        `The branch ${row.branch} on GitHub is not at your latest commit ${short(head)}: push it first, then open the pull request.`,
        'conflict',
      );
    }
    await assertOpenableHead(token, project, row.branch);
    const already = await reconcilePullOf({ token, project }, row);
    const found =
      already !== null && already.state === 'open'
        ? { number: already.number, url: already.url }
        : null;
    const opened =
      found ??
      (await createPull(token, project, {
        head: row.branch,
        base: input.base ?? row.baseBranch,
        title: input.title,
        body: input.body,
        draft: input.draft,
      }));
    await row.update({ prNumber: opened.number });
    publishWorktree(row);
    return {
      created: found === null,
      result: { ...opened, alreadyOpen: found !== null, publish: await publishView(row) },
    };
  });
