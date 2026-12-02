import * as v from 'valibot';
import Worktree from '../../database/models/Worktree';
import { GitChangeFieldsSchema } from '../../../shared/validation/LibraryChange';
import type {
  GitAction,
  GitChangeFields,
  GitMergeMethod,
} from '../../../shared/validation/LibraryChange';
import { liveWorktreeStatuses } from '../../../shared/validation/Worktree';
import { shortSha as short } from '../git/git';
import { repoGit } from '../git/repoGit';
import { GithubError, githubApi } from '../github/client';
import { LibraryError } from '../library/errors';
import { shownText, WorktreeError } from './errors';
import { branchPath, isProtectedBranch, readPull, remoteBranchTip, repoInfo } from './github';
import type { PullSummary } from './github';
import { assessLoss, HUB_IDENTITY, markAttention, removeWorktree } from './lifecycle';
import { withProjectLock } from './lock';
import { repoPath } from './paths';
import { attachGithub } from '../projects/attach';
import { fetchRepo } from './fetch';
import { gitProjectOf, gitTokenOf, repoProjectOf, unpublishedDefault } from './project';
import type { GitProject, RepoProject } from './project';
import { openPull, prCreateOfBranch } from './pullOpen';
import { pullOfWorktree } from './pull';
import { refreshShared } from './shared';
import { runningTurn } from '../sessions/turns';
import { publishWorktree } from './store';

/*
 * The git actions that wait for the owner before they run (shared/validation/LibraryChange.ts
 * GitChangeFieldsSchema): pushing a worktree's branch, opening its pull request, merging it (with
 * the branch on GitHub deleted after, when asked), opening an issue, removing a worktree that
 * holds uncommitted or unpushed work, and, in a project with no GitHub repository, merging a
 * worktree's branch into the default branch of the hub's own repository (localMerge, git_merge),
 * after which the project's shared folder is moved to the new tip (shared.ts). The same request with
 * no worktree (worktreeId null) merges a branch only the hub works in: the rules sync's (rulesSync/). The GitHub actions
 * refuse a project with no GitHub repository, and the local merge one on GitHub. Giving such a
 * project a GitHub repository (attachGithub, projects/attach.ts) is one too, and waits for the
 * owner whatever the project's switches, since it changes where the project's code goes
 * (sessions/hubGitLocal.ts submits it straight to the Inbox); so does a push that first publishes
 * the default branch to an empty repository (publishDefault). Each is described here as a request
 * (requestFields), and run here (runGitAction): by the tool at once when the project's switch for
 * that action is off (shared/validation/Project.ts waitsForOwner), or by the owner's approval of
 * the Inbox request (library/changes.ts, through gitChangeSpec in changeKinds.ts).
 *
 * A pull request opens for a worktree's branch, or with no worktree (worktreeId null, branch set) for
 * any branch pushed to the project's repository (pullOpen.ts).
 *
 * Running re-reads everything it acts on and refuses, with a reason the owner or the agent reads,
 * what no longer holds: the worktree no longer the requesting session's (rowOf), the branch moved
 * on from the commit that was asked for, the branch now the default or a protected one, a removal
 * whose work is no longer exactly what was asked (its loss fingerprint, lifecycle.ts) or whose
 * session has a run going. After a merge the worktree is removed only while its session has no run
 * going; otherwise it stays until the run ends and the reconcile pass removes it as merged. A push
 * and a pull request's opening also need the worktree still live and not being removed (liveRow);
 * a merge and a removal read it with rowOf, so one already removed by an earlier attempt counts as
 * done (below). Those refusals leave the request pending.
 *
 * Each run picks up where an earlier attempt stopped, since the GitHub side and the worktree rows
 * are written outside the approval's transaction and an approval that failed part way stays
 * pending: a push of a commit already there, a pull request already open for the branch, a pull
 * request already merged (on to the clean-up), a worktree already removed, and an issue an earlier
 * attempt made (found by the request's key in its body) all count as done, so a retried approval
 * finishes the job and the session is told what is true.
 *
 * Nothing here force-pushes or deletes a branch on GitHub except a merged pull request's own head
 * branch, when the approved pr_merge asked for it.
 */

export interface GitActionDone {
  // the pull request or issue number, or the worktree's id for a push or a removal
  targetId: number;
  text: string;
}

const LIVE: ReadonlyArray<string> = liveWorktreeStatuses;

const GONE = 'The worktree this was asked for has been removed since.';

// The worktree the request is about: the user's, an agent's (never the owner's own), the asking
// session's, in the request's project.
const rowOf = async (userId: number, fields: GitChangeFields): Promise<Worktree> => {
  if (fields.worktreeId === null) throw new Error(`A ${fields.action} request names no worktree`);
  const row = await Worktree.findOne({ where: { id: fields.worktreeId, userId, kind: 'agent' } });
  if (row === null) throw new WorktreeError(GONE);
  if (row.projectId !== fields.projectId) throw new Error(`Worktree ${row.id} changed project`);
  if (
    fields.sessionId !== undefined &&
    fields.sessionId !== null &&
    row.sessionId !== fields.sessionId
  ) {
    throw new WorktreeError('The worktree this was asked for is no longer the asking session’s.');
  }
  return row;
};

// The same, still live and not being removed.
const liveRow = async (userId: number, fields: GitChangeFields): Promise<Worktree> => {
  const row = await rowOf(userId, fields);
  if (!LIVE.includes(row.status) || row.removalReason !== null) throw new WorktreeError(GONE);
  return row;
};

// The head of the worktree now, which must still be the commit that was asked for.
const headStill = async (row: Worktree, commit: string | null): Promise<string> => {
  const { head } = await repoGit.status(repoPath(row.projectId), row.path);
  if (head === null) throw new WorktreeError(`The branch ${row.branch} has no commit yet.`);
  if (commit !== null && head !== commit) {
    throw new WorktreeError(
      `The branch ${row.branch} has moved on from ${short(commit)} to ${short(head)} since this was asked for, so it was not done. Ask again for the branch as it is now.`,
    );
  }
  return head;
};

// Refuses a branch that is the default or protected on GitHub: changes reach those through a PR.
export const assertPushable = async (
  token: string,
  project: GitProject,
  branch: string,
): Promise<void> => {
  const { defaultBranch } = await repoInfo(token, project.slug);
  if (branch === defaultBranch) {
    throw new WorktreeError(
      `${branch} is the repository's default branch: nothing is pushed to it. Changes reach it through a pull request (pr_create).`,
    );
  }
  if (await isProtectedBranch(token, project.slug, branch)) {
    throw new WorktreeError(
      `${branch} is protected on GitHub: nothing is pushed to it. Changes reach it through a pull request.`,
    );
  }
};

/*
 * A push asked for while the project's GitHub repository was still empty (fields.base: the hub's
 * own default branch, project.ts unpublishedDefault) publishes that branch first, as the
 * repository's first branch, so GitHub makes it the default, and takes the attach's unpublished
 * mark away. Under the project's lock, after a fetch, judged as every read judges it
 * (worktrees/relation.ts): still empty, it is pushed (never forced: a branch made there meanwhile
 * refuses it); GitHub's default branch holding the hub's whole history already (an earlier attempt
 * of this request, or someone by hand), nothing more is needed; GitHub holding history unrelated to
 * it, or gone separate ways from it, refuses the push with the judgement's words, pushing nothing.
 */
const publishDefault = async (
  project: GitProject,
  token: string,
  branch: string,
): Promise<string> => {
  const repoDir = repoPath(project.id);
  await fetchRepo(project, token);
  const local = await repoGit.tipOf(repoDir, `refs/heads/${branch}`);
  if (local === null) {
    throw new WorktreeError(`The hub's branch ${branch} has no commit to publish.`);
  }
  const held = await unpublishedDefault(project);
  if (held === null) return '';
  if (held.refusal !== null) throw new WorktreeError(held.refusal);
  if (held.branch !== branch) {
    throw new WorktreeError(
      `The project's default branch is now ${held.branch}, not ${branch} as asked, so nothing was pushed. Ask again.`,
    );
  }
  const result = await repoGit.push(repoDir, { slug: project.slug, token, sha: local, branch });
  if (result.state === 'rejected') {
    throw new WorktreeError(
      `GitHub refused to publish ${branch} (${result.reason}); nothing more was pushed.`,
      result.reason,
    );
  }
  await repoGit.clearUnpublished(repoDir);
  // GitHub's default branch learned and the shared folder on it, as after any fetch
  await fetchRepo(project, token);
  return `Published ${branch} at ${short(local)} as the first branch of ${project.slug}. `;
};

const push = async (userId: number, fields: GitChangeFields): Promise<GitActionDone> => {
  const row = await liveRow(userId, fields);
  const project = await gitProjectOf(userId, row.projectId);
  const token = await gitTokenOf(userId);
  await assertPushable(token, project, row.branch);
  return withProjectLock(row.projectId, async () => {
    const head = await headStill(row, fields.commit);
    const first = fields.base === null ? '' : await publishDefault(project, token, fields.base);
    const result = await repoGit.push(repoPath(row.projectId), {
      slug: project.slug,
      token,
      sha: head,
      branch: row.branch,
    });
    if (result.state === 'rejected') {
      throw new WorktreeError(
        result.diverged
          ? `GitHub refused the push of ${row.branch}: the branch on GitHub has commits yours lacks (${result.reason}). Run git_sync to bring them in, then push again; the hub never force-pushes.`
          : `GitHub refused the push of ${row.branch} (${result.reason}).`,
        result.reason,
      );
    }
    await row.update({ pushedSha: head });
    publishWorktree(row);
    return {
      targetId: row.id,
      text:
        first +
        (result.state === 'upToDate'
          ? `The branch ${row.branch} on GitHub already had commit ${short(head)}; nothing new was pushed.`
          : `Pushed commit ${short(head)} to the branch ${row.branch} of ${project.slug}.`),
    };
  });
};

const prCreate = async (userId: number, fields: GitChangeFields): Promise<GitActionDone> =>
  fields.worktreeId === null
    ? prCreateOfBranch(userId, fields)
    : prCreateOfWorktree(userId, fields);

const prCreateOfWorktree = async (
  userId: number,
  fields: GitChangeFields,
): Promise<GitActionDone> => {
  const row = await liveRow(userId, fields);
  const project = await gitProjectOf(userId, row.projectId);
  const token = await gitTokenOf(userId);
  const head = await headStill(row, fields.commit);
  if ((await repoGit.remoteTip(repoPath(row.projectId), row.branch)) !== head) {
    throw new WorktreeError(
      `The branch ${row.branch} on GitHub is not at your latest commit ${short(head)}: push it first (git_push), then open the pull request.`,
    );
  }
  const already = await pullOfWorktree(token, project.slug, row);
  const opened =
    already !== null && already.state === 'open'
      ? { number: already.number, url: already.url }
      : await openPull(token, project, {
          head: row.branch,
          base: fields.base ?? row.baseBranch,
          fields,
        });
  await row.update({ prNumber: opened.number });
  publishWorktree(row);
  return { targetId: opened.number, text: `Opened pull request #${opened.number}: ${opened.url}` };
};

// Why GitHub did not do something, in the hub's words: GitHub's own text is not quoted here, since
// this line reaches the agent inside an answer, outside the fence.
const githubFailure = (error: unknown): string =>
  error instanceof GithubError ? `GitHub answered ${error.status}` : 'GitHub could not be asked';

/*
 * Deletes a merged pull request's branch on GitHub, only while it is still at the merged head:
 * a branch that has moved on since (someone pushed to it after the merge) is kept, since deleting
 * it would throw that work away. A 404 on the delete counts as gone only once GitHub confirms the
 * ref is not there.
 */
const deleteRemoteBranch = async (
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
const mergeOfRemoved = async (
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
const assertSamePull = (pull: PullSummary, fields: GitChangeFields): void => {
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

const prMerge = async (userId: number, fields: GitChangeFields): Promise<GitActionDone> => {
  const row = await rowOf(userId, fields);
  const project = await gitProjectOf(userId, row.projectId);
  const token = await gitTokenOf(userId);
  if (row.removedAt !== null) return mergeOfRemoved(row, fields, { token, slug: project.slug });
  const pull = await pullOfWorktree(token, project.slug, row);
  if (pull === null) {
    throw new WorktreeError(`The branch ${row.branch} has no pull request to merge.`);
  }
  assertSamePull(pull, fields);
  if (!pull.merged) {
    if (row.removalReason !== null) throw new WorktreeError(GONE);
    if (pull.state !== 'open') {
      throw new WorktreeError(`Pull request #${pull.number} is closed, so it cannot be merged.`);
    }
    if (fields.commit !== null && pull.headSha !== fields.commit) {
      throw new WorktreeError(
        `Pull request #${pull.number} has moved on from ${short(fields.commit)} to ${short(pull.headSha)} since the merge was asked for, so it was not merged. Ask again.`,
      );
    }
    const method: GitMergeMethod = fields.method ?? 'squash';
    await githubApi.request(token, 'PUT', `/repos/${project.slug}/pulls/${pull.number}/merge`, {
      merge_method: method,
      sha: pull.headSha,
    });
  }
  const notes: Array<string> = [`Merged pull request #${pull.number} (${pull.url}).`];
  if (fields.deleteBranch === true) {
    notes.push(await deleteRemoteBranch(token, project, row.branch, pull.headSha));
  }
  await row.update({ mergedAt: row.mergedAt ?? new Date(), prNumber: pull.number });
  notes.push(await cleanUpMerged(row, pull.headSha));
  return { targetId: pull.number, text: notes.join(' ') };
};

/*
 * After a merge: the worktree goes when everything in it reached the pull request (its head is in
 * the pull request's history) and its session has no run going; removeWorktree fetches from GitHub
 * and checks again before it deletes. A session that is running (the agent's own merge, with the
 * project's merge switch off) keeps it until the run ends, when the reconcile pass removes it as merged. One
 * holding other work is kept and marked for the owner.
 */
// What a merge landed in, in the clean-up's words: the pull request, or the default branch of a
// project with no GitHub repository.
interface Landed {
  into: string;
  what: string;
}

const PULL: Landed = { into: 'the pull request', what: 'Its pull request was merged' };

const cleanUpMerged = async (
  row: Worktree,
  pullHead: string,
  { into, what }: Landed = PULL,
): Promise<string> => {
  if (row.sessionId !== null && runningTurn(row.sessionId) !== undefined) {
    return `Your worktree stays until this run ends; then the hub removes it, if everything in it is in ${into}.`;
  }
  try {
    await removeWorktree(row, 'merged', { safe: [pullHead], notWhileRunning: true });
    return 'Your worktree and its local branch were removed.';
  } catch (error) {
    if (!(error instanceof WorktreeError)) throw error;
    const { lost } = await assessLoss(row, [pullHead]);
    if (lost === null) return `Your worktree was kept: ${error.message}`;
    await markAttention(row, `${what}, but it still holds ${lost}.`);
    return `Your worktree was kept because it holds ${lost}; it is marked as needing the owner's attention.`;
  }
};

interface CreatedIssue {
  number: number;
  html_url?: string;
  body?: string | null;
  pull_request?: unknown;
}

// The line a request's issue carries so a retry can find it; invisible where GitHub renders it.
const issueMarker = (key: string): string => `<!-- ai-hub git request ${key} -->`;

// The issue an earlier attempt of this request opened: found by its key through GitHub's search,
// else among the newest issues (search can lag behind a new issue), up to ISSUE_PAGES pages.
const ISSUE_PAGES = 3;

const issueMadeBefore = async (
  token: string,
  slug: string,
  marker: string,
  key: string,
): Promise<CreatedIssue | undefined> => {
  const found = await githubApi
    .request<{ items?: Array<CreatedIssue> }>(
      token,
      'GET',
      `/search/issues?q=${encodeURIComponent(`repo:${slug} "${key}" in:body`)}&per_page=10`,
    )
    .catch(() => ({ items: [] as Array<CreatedIssue> }));
  const mine = (issue: CreatedIssue): boolean =>
    issue.pull_request === undefined && (issue.body ?? '').includes(marker);
  const hit = (found.items ?? []).find(mine);
  if (hit !== undefined) return hit;
  for (let page = 1; page <= ISSUE_PAGES; page += 1) {
    const recent = await githubApi.request<Array<CreatedIssue>>(
      token,
      'GET',
      `/repos/${slug}/issues?state=all&sort=created&direction=desc&per_page=100&page=${page}`,
    );
    const made = recent.find(mine);
    if (made !== undefined || recent.length < 100) return made;
  }
  return undefined;
};

const issueCreate = async (userId: number, fields: GitChangeFields): Promise<GitActionDone> => {
  const project = await gitProjectOf(userId, fields.projectId);
  const token = await gitTokenOf(userId);
  const marker = fields.key === undefined ? null : issueMarker(fields.key);
  if (marker !== null && fields.key !== undefined) {
    const made = await issueMadeBefore(token, project.slug, marker, fields.key);
    if (made !== undefined) {
      return {
        targetId: made.number,
        text: `Opened issue #${made.number}: ${made.html_url ?? ''}`.trimEnd(),
      };
    }
  }
  const created = await githubApi.request<CreatedIssue>(
    token,
    'POST',
    `/repos/${project.slug}/issues`,
    {
      title: fields.title ?? 'Untitled',
      body: `${fields.content ?? ''}${marker === null ? '' : `\n\n${marker}`}`,
      ...(fields.labels.length === 0 ? {} : { labels: fields.labels }),
    },
  );
  const url = created.html_url ?? `https://github.com/${project.slug}/issues/${created.number}`;
  return { targetId: created.number, text: `Opened issue #${created.number}: ${url}` };
};

const worktreeRemove = async (userId: number, fields: GitChangeFields): Promise<GitActionDone> => {
  const row = await rowOf(userId, fields);
  if (row.removedAt === null) {
    // pinned to what the owner saw: exactly the work the request fingerprinted, no run going
    await removeWorktree(row, 'removed', {
      approved: fields.lossToken ?? null,
      notWhileRunning: true,
    });
  }
  return {
    targetId: row.id,
    text: `The worktree on branch ${row.branch} was removed, with its local branch and everything in it that was not pushed.`,
  };
};

// Merges the commit `from` into the hub repository's default branch, which must still be `target`
// (as asked); conflicts are the result's, for the caller to word. The project's lock is held.
const mergeIntoDefault = async (
  repoDir: string,
  { target, from, message }: { target: string; from: string; message: string },
): Promise<Awaited<ReturnType<typeof repoGit.mergeInto>>> => {
  const current = await repoGit.localDefault(repoDir);
  if (current !== target) {
    throw new WorktreeError(
      `The project's default branch is now ${current ?? 'unset'}, not ${target} as asked; nothing was merged. Ask again.`,
    );
  }
  return repoGit.mergeInto(repoDir, { branch: target, from, by: HUB_IDENTITY, message });
};

/*
 * Merges the worktree's branch, at the commit that was asked for, into the default branch of the
 * hub's repository (a project with no GitHub repository): a fast-forward when the default branch
 * has nothing the branch lacks, else a merge commit by the hub; with conflicts nothing changes and
 * the agent is told to bring the default branch in with git_sync first. Then, as after a pull
 * request's merge, the worktree goes when nothing in it is lost and its session has no run going.
 * A retry after a merge that landed finds the branch already in and carries on to the clean-up.
 */
const localMerge = async (userId: number, fields: GitChangeFields): Promise<GitActionDone> => {
  if (fields.worktreeId === null) return branchMerge(userId, fields);
  const row = await rowOf(userId, fields);
  const project = await repoProjectOf(userId, row.projectId);
  if (project.github !== null) {
    throw new WorktreeError(
      `The project ${project.name} is on GitHub: its work lands through a pull request (pr_create, then pr_merge), not git_merge.`,
    );
  }
  const target = fields.base ?? row.baseBranch;
  if (row.removedAt !== null) {
    if (row.mergedAt === null) throw new WorktreeError(GONE);
    return {
      targetId: row.id,
      text: `${row.branch} is merged into ${target} and its worktree removed.`,
    };
  }
  if (row.removalReason !== null) throw new WorktreeError(GONE);
  const repoDir = repoPath(project.id);
  const merged = await withProjectLock(project.id, async () => {
    const head = await headStill(row, fields.commit);
    const result = await mergeIntoDefault(repoDir, {
      target,
      from: head,
      message: `Merge ${row.branch} into ${target}`,
    });
    if (result.state === 'conflicts') {
      const paths = result.paths.join(', ');
      throw new WorktreeError(
        `${row.branch} conflicts with ${target} in ${result.paths.length} ${result.paths.length === 1 ? 'file' : 'files'} (${paths}); nothing was merged. Run git_sync to bring ${target} into your branch, resolve the conflicts there and git_commit them, then ask again.`,
        paths,
      );
    }
    await row.update({ mergedAt: row.mergedAt ?? new Date() });
    await refreshShared(project);
    return { ...result, head };
  });
  publishWorktree(row);
  const how = {
    upToDate: `${target} already had everything on ${row.branch} up to ${short(merged.head)}`,
    fastForward: `Fast-forwarded ${target} to ${short(merged.head)} from ${row.branch}`,
    merged: `Merged ${row.branch} (up to ${short(merged.head)}) into ${target}`,
  }[merged.state];
  const landed = { into: target, what: `Its branch was merged into ${target}` };
  return { targetId: row.id, text: `${how}. ${await cleanUpMerged(row, merged.head, landed)}` };
};

/*
 * A localMerge request with no worktree (worktreeId null): a branch of the hub repository that no
 * session works in, which only the hub makes (the rules sync's `hub/rules-sync-<ms>` branch,
 * rulesSync/publish.ts). It is merged, at the commit that was asked for, into the default branch as
 * a worktree's branch is (localMerge), then the branch is deleted (only while still at that commit)
 * and the shared folder follows. The project's lock is held by the caller, so the rules sync can run
 * it at once from inside its own pass when the project's merge switch is off.
 */
export const mergeBranchHeld = async (
  project: RepoProject,
  fields: GitChangeFields,
): Promise<string> => {
  const { branch, commit, base: target } = fields;
  if (branch === null || commit === null || target === null) {
    throw new Error('A merge with no worktree names its branch, its commit and its base');
  }
  const repoDir = repoPath(project.id);
  const tip = await repoGit.tipOf(repoDir, `refs/heads/${branch}`);
  if (tip === null) {
    throw new WorktreeError(`The branch ${branch} is gone, so nothing was merged.`);
  }
  if (tip !== commit) {
    throw new WorktreeError(
      `The branch ${branch} has moved on from ${short(commit)} to ${short(tip)} since this was asked for, so it was not merged. A newer request replaces this one.`,
    );
  }
  const result = await mergeIntoDefault(repoDir, {
    target,
    from: tip,
    message: `Merge ${branch} into ${target}`,
  });
  if (result.state === 'conflicts') {
    throw new WorktreeError(
      `${branch} conflicts with ${target} in ${result.paths.length} ${result.paths.length === 1 ? 'file' : 'files'} (${result.paths.join(', ')}); nothing was merged.`,
      result.paths.join(', '),
    );
  }
  await repoGit.deleteBranchAt(repoDir, branch, tip);
  await refreshShared(project);
  return `Merged ${branch} (up to ${short(tip)}) into ${target}.`;
};

const branchMerge = async (userId: number, fields: GitChangeFields): Promise<GitActionDone> => {
  const project = await repoProjectOf(userId, fields.projectId);
  if (project.github !== null) {
    throw new WorktreeError(
      `The project ${project.name} is on GitHub: its work lands through a pull request (pr_create, then pr_merge), not git_merge.`,
    );
  }
  const text = await withProjectLock(project.id, async () => mergeBranchHeld(project, fields));
  return { targetId: project.id, text };
};

// Gives a project with no GitHub repository the one asked for (projects/attach.ts), which refuses,
// changing nothing, what does not line up; a retry once it is attached is answered as done.
const attachGithubRun = async (userId: number, fields: GitChangeFields): Promise<GitActionDone> => {
  if (fields.githubUrl === undefined) {
    throw new Error('An attachGithub request names no repository');
  }
  const { project, text } = await attachGithub(userId, fields.projectId, fields.githubUrl);
  return { targetId: project.id, text };
};

// workflow_dispatch's read-back: the run it started is looked for on GitHub up to this many times,
// waiting this long between looks (a run is registered a moment after the 204 answer)
const DISPATCH_LOOKS = 3;
const DISPATCH_LOOK_WAIT_MS = 1_000;
// GitHub's clock and the hub's differ: a run counts as started by this dispatch when GitHub dates it
// no earlier than the dispatch, less this much
const DISPATCH_CLOCK_SKEW_MS = 5_000;

interface WorkflowRunAnswer {
  id: number;
  created_at?: string;
  html_url?: string;
  status?: string;
}

/*
 * Starts a workflow with a workflow_dispatch trigger on a branch (POST .../dispatches, which answers
 * 204 and no run id), then reads back from GitHub the newest run of that workflow on that branch
 * from the dispatch on (workflow_dispatch event), since a refusal or a dropped event would otherwise
 * look like success. The read-back never throws: the dispatch has happened by then, and a retried
 * approval would start a second run. Several runs a second apart are not told apart: the newest wins,
 * so the answer names it as the newest since the dispatch, not as certainly this one.
 * O(DISPATCH_LOOKS) GitHub requests.
 */
const workflowDispatchRun = async (
  userId: number,
  fields: GitChangeFields,
): Promise<GitActionDone> => {
  const { workflow, branch } = fields;
  if (workflow === undefined || branch === null) {
    throw new Error('A workflowDispatch request names no workflow or branch');
  }
  const project = await gitProjectOf(userId, fields.projectId);
  const token = await gitTokenOf(userId);
  const base = `/repos/${project.slug}/actions/workflows/${encodeURIComponent(workflow)}`;
  const dispatchedAt = Date.now();
  await githubApi.request(token, 'POST', `${base}/dispatches`, {
    ref: branch,
    ...(fields.inputs === undefined ? {} : { inputs: fields.inputs }),
  });
  const started = `Asked GitHub to start the workflow ${workflow} on the branch ${branch}.`;
  for (let look = 0; look < DISPATCH_LOOKS; look += 1) {
    if (look > 0) await new Promise((resolve) => setTimeout(resolve, DISPATCH_LOOK_WAIT_MS));
    try {
      const { items } = await githubApi.list<WorkflowRunAnswer>(
        token,
        `${base}/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=10`,
        (answer) =>
          (answer as { workflow_runs?: Array<WorkflowRunAnswer> } | null)?.workflow_runs ?? [],
      );
      const since = items
        .filter((run) => Date.parse(run.created_at ?? '') >= dispatchedAt - DISPATCH_CLOCK_SKEW_MS)
        .toSorted((a, b) => b.id - a.id)[0];
      if (since !== undefined) {
        return {
          targetId: project.id,
          text: `${started} The newest run of that workflow on that branch since the dispatch is run ${since.id} (${since.status ?? 'status unknown'})${since.html_url === undefined ? '' : `: ${since.html_url}`}. Another run started at the same moment would look the same here; read the branch's runs with ci_runs.`,
        };
      }
    } catch (error) {
      if (!(error instanceof GithubError)) throw error;
      return {
        targetId: project.id,
        text: `${started} Reading the run back failed (${error.message}); read the branch's runs with ci_runs.`,
      };
    }
  }
  return {
    targetId: project.id,
    text: `${started} No run of it had registered on GitHub yet when this looked; read the branch's runs with ci_runs. If none appears, the workflow has no workflow_dispatch trigger on that branch.`,
  };
};

const RUNNERS: Record<
  GitAction,
  (userId: number, fields: GitChangeFields) => Promise<GitActionDone>
> = {
  push,
  prCreate,
  prMerge,
  issueCreate,
  worktreeRemove,
  localMerge,
  attachGithub: attachGithubRun,
  workflowDispatch: workflowDispatchRun,
};

export const runGitAction = async (
  userId: number,
  fields: GitChangeFields,
): Promise<GitActionDone> => RUNNERS[fields.action](userId, fields);

// The actions that take a session out of its worktree when they succeed.
export const leavesWorktree = (fields: GitChangeFields): boolean =>
  fields.action === 'prMerge' ||
  fields.action === 'worktreeRemove' ||
  fields.action === 'localMerge';

// A request as the Inbox shows it: the whole action, with one line naming it.
export const requestFields = (
  project: Pick<RepoProject, 'id' | 'name'>,
  action: GitAction,
  input: Partial<Omit<GitChangeFields, 'action' | 'project' | 'projectId' | 'name' | 'detail'>> & {
    name: string;
    detail: string;
  },
): GitChangeFields => ({
  action,
  project: project.name,
  projectId: project.id,
  worktreeId: input.worktreeId ?? null,
  branch: input.branch ?? null,
  commit: input.commit ?? null,
  base: input.base ?? null,
  title: input.title ?? null,
  content: input.content ?? null,
  method: input.method ?? null,
  deleteBranch: input.deleteBranch ?? null,
  prNumber: input.prNumber ?? null,
  draft: input.draft ?? null,
  labels: input.labels ?? [],
  name: input.name,
  detail: input.detail,
  key: input.key ?? crypto.randomUUID(),
  ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
  ...(input.lossToken === undefined ? {} : { lossToken: input.lossToken }),
  ...(input.githubUrl === undefined ? {} : { githubUrl: input.githubUrl }),
  ...(input.workflow === undefined ? {} : { workflow: input.workflow }),
  ...(input.inputs === undefined ? {} : { inputs: input.inputs }),
});

const refusal = (message: string): LibraryError => new LibraryError(message, 'conflict');

/*
 * The library change kind 'git' (library/changeKinds.ts): proposed whole by the git tools, checked
 * against the schema and the user's own rows, and applied by running it. Its refusals reach the
 * owner as the request's applyError, and the request stays pending for a reject or a retry.
 */
export const gitChangeSpec = {
  validate: (operation: string, input: unknown): GitChangeFields => {
    if (operation !== 'create') {
      throw refusal('A git action is only ever asked for, never changed.');
    }
    return v.parse(GitChangeFieldsSchema, input);
  },
  owned: async (userId: number, fields: GitChangeFields): Promise<void> => {
    await repoProjectOf(userId, fields.projectId).catch((error: unknown) => {
      throw refusal(shownText(error) ?? 'No such project');
    });
    if (fields.worktreeId !== null) {
      // an agent's git action never names the owner's own worktree
      const row = await Worktree.findOne({
        where: { id: fields.worktreeId, userId, kind: 'agent' },
      });
      if (row === null) throw new LibraryError('No such worktree', 'notFound');
    }
  },
  apply: async (userId: number, fields: GitChangeFields): Promise<number> => {
    try {
      return (await runGitAction(userId, fields)).targetId;
    } catch (error) {
      const text = shownText(error);
      if (text !== null) throw refusal(text);
      throw error;
    }
  },
};
