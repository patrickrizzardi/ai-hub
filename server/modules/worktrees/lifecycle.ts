import { createHash } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { UniqueConstraintError } from 'sequelize';
import Worktree from '../../database/models/Worktree';
import type { WorktreeRemovalReason } from '../../../shared/validation/Worktree';
import { BRANCH_NAME_RULE, isBranchName } from '../../../shared/validation/Worktree';
import { repoGit } from '../git/repoGit';
import type { Identity } from '../git/repoGit';
import { WorktreeError } from './errors';
import { isProtectedBranch, repoInfo } from './github';
import { fetchHeld, fetchRepo } from './fetch';
import { withProjectLock } from './lock';
import { isRepoPath, isWorktreePath, newWorktreePath, repoPath, reposRoot } from './paths';
import type { RepoProject } from './project';
import {
  asGithub,
  baseRefOf,
  branchRefOf,
  branchRefsOfProject,
  gitTokenOf,
  unpublishedDefault,
} from './project';
import { heldCount, isBusy } from '../sessions/turns';
import { editors } from '../editor/editors';
import { holdForRemoval, liveWorktreeOf, publishWorktree } from './store';

/*
 * A worktree from birth to removal (shared/validation/Worktree.ts has the statuses).
 *
 * createWorktree is the one way one is made: for the calling session only (one live worktree per
 * session, which the database holds too), in the session's own project. In a project on GitHub,
 * under the project's lock it makes the hub's repository if it is not there yet, fetches every
 * branch from GitHub (fetch.ts fetchRepo, which refreshes the shared folder too), and checks a new
 * local branch out at the base's tip on GitHub, or, when the branch already exists on GitHub, at
 * that branch's tip, so a session can pick up a branch another session pushed. The default branch
 * and a protected branch are refused: work reaches them through a pull request. A project given a
 * GitHub repository that was still empty (projects/attach.ts) starts its worktrees from the hub's
 * own default branch until the first push publishes it (project.ts unpublishedDefault). In a project with no
 * GitHub repository the hub's repository is where its branches live: the base is always its default
 * branch, a branch already there is checked out as it is (so a session picks up one an earlier
 * worktree or the conversion left), and a new one starts at the default branch's tip; its work
 * lands on the default branch through git_merge. Either way a name that clashes with an existing
 * branch as a folder of it or one of its folders (refClash), which git could not create, is
 * refused. The row is written before git touches the disk; a git failure cleans up what it made and
 * closes the row as removed, or, when the clean-up fails too, leaves the row with its removalReason
 * for the reconcile pass to finish. The caller gets the original error either way.
 *
 * assessLoss says what removing a worktree would throw away: uncommitted changes, a merge in
 * progress, and commits on its HEAD (or, with the folder gone, on its local branch) that are on
 * neither its base nor its own branch as last fetched from GitHub, nor in any of the commits the
 * caller knows are safe (a merged pull request's head). What the hub once pushed counts for nothing
 * on its own: a branch deleted or rewritten on GitHub since makes that work unpushed again. In a
 * project with no GitHub repository, the commits that count as safe are those on its base branch in
 * the hub's repository; the worktree's own branch goes with it, so a commit only there is lost.
 *
 * removeWorktree is the one way one goes, whatever the reason. Under the project's lock, right
 * before anything is deleted, it fetches from GitHub and reads the worktree again, and refuses when
 * it holds work the caller did not allow (nothing, unless an approval or the owner pinned exactly
 * the work they saw by its fingerprint, which must still match), when the fetch failed and the
 * worktree has an uncommitted change, a merge in progress or a commit beyond its base, or when the
 * caller asks it not to while the session has a run going. Then it stops an editor open on the
 * worktree (editor/editors.ts), so no editor process runs in the folder it deletes, writes the
 * reason (removalReason, the row still live), removes the folder, git's metadata and the local branch
 * (git/repoGit.ts dropWorktree, each step a no-op once done), and marks the row with that final
 * status. A crash in between leaves a live row with its reason set, which the reconcile pass
 * finishes only if nothing would be lost by then.
 */

// What removing a worktree would throw away, and its words; lost is null when nothing.
// beyondBase counts the commits on HEAD (or the local branch) that its base on GitHub lacks, which
// needs no other remote judgement.
export interface Loss {
  head: string | null;
  changes: number;
  merging: boolean;
  unpushed: number;
  beyondBase: number;
  lost: string | null;
  // what was read, to pin an approval to it (git/repoGit.ts fingerprint)
  fingerprint: string;
}

// Where a commit has to be to count as safe, in a loss's words: GitHub, or the base branch in the
// hub's repository for a project with none (`intoBase`).
export const lossText = ({
  changes,
  merging,
  unpushed,
  intoBase = null,
}: Pick<Loss, 'changes' | 'merging' | 'unpushed'> & { intoBase?: string | null }):
  string | null => {
  const where = intoBase === null ? 'pushed to GitHub' : `merged into ${intoBase}`;
  const parts = [
    ...(merging ? ['a merge in progress'] : []),
    ...(changes === 0 ? [] : [`${changes} uncommitted ${changes === 1 ? 'change' : 'changes'}`]),
    ...(unpushed === 0
      ? []
      : [`${unpushed} ${unpushed === 1 ? 'commit' : 'commits'} not ${where}`]),
  ];
  return parts.length === 0 ? null : parts.join(' and ');
};

// What a worktree holds that is not kept elsewhere (see the header). `safe` are commits known to be
// kept.
export const assessLoss = async (row: Worktree, safe: Array<string> = []): Promise<Loss> => {
  const repoDir = repoPath(row.projectId);
  // a project gone since counts as one on GitHub: nothing in the hub's repository is then trusted
  const kind = (await branchRefsOfProject(row.projectId)) ?? {
    id: row.projectId,
    github: { slug: '', owner: '' },
  };
  const baseRef = await baseRefOf(kind, row.baseBranch);
  const keep = [
    baseRef,
    // in a project with no GitHub repository the worktree's own branch is what removal deletes
    ...(kind.github === null ? [] : [branchRefOf(kind, row.branch)]),
    ...safe,
  ];
  const present = await exists(row.path);
  const state = present ? await repoGit.status(repoDir, row.path) : null;
  const head =
    state === null ? await repoGit.tipOf(repoDir, `refs/heads/${row.branch}`) : state.head;
  const unpushedIds = head === null ? [] : await repoGit.commitsNotIn(repoDir, head, keep);
  const beyondBase = head === null ? 0 : await repoGit.countNotIn(repoDir, head, [baseRef]);
  const loss = {
    head,
    changes: state?.entries.length ?? 0,
    merging: state?.merging ?? false,
    unpushed: unpushedIds.length,
    beyondBase,
  };
  const fingerprint = present
    ? await repoGit.fingerprint(repoDir, row.path, unpushedIds)
    : createHash('sha256')
        .update(`gone\0${head ?? 'none'}\0${unpushedIds.join(',')}`)
        .digest('hex');
  return {
    ...loss,
    lost: lossText({ ...loss, intoBase: kind.github === null ? row.baseBranch : null }),
    fingerprint,
  };
};

export const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

// What a session is told once its new worktree is where it works: after worktree_create, or as
// the first message of a session dispatch_agent started in one (sessions/dispatch.ts).
export const worktreeReadyText = (project: RepoProject, row: Worktree): string => {
  const lands =
    project.github === null
      ? `git_commit commits it and git_merge lands it on ${row.baseBranch}`
      : 'the git tools commit and push it';
  return `Your worktree on the branch ${row.branch} (from ${row.baseBranch}) is ready at ${row.path}, and from this message on you work in it: your files there, git status, diff and log read it, and ${lands}. Its dependencies are not installed: run the project's install (bun install, npm install or the like) before you build or test.`;
};

// Who an agent's commits are by: its name, with characters git refuses in a name taken out, and a
// stable address per agent on a domain that receives no mail.
export const agentIdentity = (agentId: number, name: string): Identity => ({
  name: name.replaceAll(/[<>\n\r\0]/g, '').trim() || `agent ${agentId}`,
  email: `agent-${agentId}@noreply.ai-hub.invalid`,
});

// Who the hub's own commits are by: a merge into a project's default branch in the hub's
// repository (gated.ts localMerge), a project's first commit (projects.ts) and the conversion's
// (projects/convert.ts).
export const HUB_IDENTITY: Identity = { name: 'AI Hub', email: 'hub@noreply.ai-hub.invalid' };

const branchRefusal = (what: string, name: string): WorktreeError =>
  new WorktreeError(`${what} "${name}" is not a branch name the hub accepts: ${BRANCH_NAME_RULE}.`);

export interface CreateRequest {
  userId: number;
  sessionId: string;
  project: RepoProject;
  branch: string;
  // left out: the repository's default branch
  base: string | undefined;
}

// What a create starts from, worked out before the lock: the base, and for a project on GitHub
// the token the fetch uses.
interface CreatePlan {
  base: string;
  token: string | null;
}

const planOnGithub = async (
  userId: number,
  project: RepoProject,
  branch: string,
  givenBase: string | undefined,
): Promise<CreatePlan> => {
  const github = asGithub(project);
  const token = await gitTokenOf(userId);
  // not published yet (GitHub empty, or holding history the hub's branch is not in): the hub's own
  // default branch is the base until the first push publishes it
  const unpublished = (await unpublishedDefault(project))?.branch ?? null;
  const { defaultBranch } =
    unpublished === null ? await repoInfo(token, github.slug) : { defaultBranch: unpublished };
  if (unpublished !== null && givenBase !== undefined && givenBase !== unpublished) {
    throw new WorktreeError(
      `The project's ${unpublished} is not on GitHub yet, so a worktree starts from ${unpublished}, the hub's own default branch, which the first git_push publishes to GitHub; leave base out or name ${unpublished}.`,
    );
  }
  const base = givenBase ?? defaultBranch;
  if (branch === defaultBranch || branch === base) {
    throw new WorktreeError(
      `The branch cannot be ${branch}: that is the ${branch === defaultBranch ? 'default' : 'base'} branch, which changes only through a pull request. Name a new branch for your work.`,
    );
  }
  if (await isProtectedBranch(token, github.slug, branch)) {
    throw new WorktreeError(
      `The branch ${branch} is protected on GitHub, so it changes only through a pull request. Name a new branch for your work.`,
    );
  }
  return { base, token };
};

const notConverted = (name: string): string =>
  `The project ${name} has no GitHub repository and its branches have not been moved into the hub's own repository yet, so no worktree can be made. The owner has to run the workspace conversion first.`;

const planInHub = async (
  project: RepoProject,
  branch: string,
  givenBase: string | undefined,
): Promise<CreatePlan> => {
  const repoDir = repoPath(project.id);
  const base =
    project.hubCheckout && (await exists(join(repoDir, 'HEAD')))
      ? await repoGit.localDefault(repoDir)
      : null;
  if (base === null || (await repoGit.tipOf(repoDir, `refs/heads/${base}`)) === null) {
    throw new WorktreeError(notConverted(project.name));
  }
  if (givenBase !== undefined && givenBase !== base) {
    throw new WorktreeError(
      `In a project with no GitHub repository a worktree starts from the default branch ${base}, where git_merge lands its work; leave base out or name ${base}.`,
    );
  }
  if (branch === base) {
    throw new WorktreeError(
      `The branch cannot be ${branch}: that is the default branch, which changes only through git_merge. Name a new branch for your work.`,
    );
  }
  return { base, token: null };
};

export const createWorktree = async ({
  userId,
  sessionId,
  project,
  branch,
  base: givenBase,
}: CreateRequest): Promise<Worktree> => {
  if (!isBranchName(branch)) throw branchRefusal('The branch', branch);
  if (givenBase !== undefined && !isBranchName(givenBase)) {
    throw branchRefusal('The base branch', givenBase);
  }
  const live = await liveWorktreeOf(userId, sessionId);
  if (live !== null) {
    throw new WorktreeError(
      `This session already has a worktree, on branch ${live.branch}. One session has one worktree: remove it first (worktree_remove), or keep working in it.`,
    );
  }
  const inHub = project.github === null;
  const { base, token } = inHub
    ? await planInHub(project, branch, givenBase)
    : await planOnGithub(userId, project, branch, givenBase);
  const repoDir = repoPath(project.id);
  const ownRef = branchRefOf(project, branch);
  return withProjectLock(project.id, async () => {
    await mkdir(reposRoot(), { recursive: true });
    await repoGit.ensureRepo(repoDir);
    await fetchRepo(project, token);
    // read after the fetch: a GitHub repository that got its first branch meanwhile is the base
    const baseRef = await baseRefOf(project, base);
    const baseTip = await repoGit.tipOf(repoDir, baseRef);
    if (baseTip === null) {
      throw new WorktreeError(
        inHub ? notConverted(project.name) : `The base branch ${base} does not exist on GitHub.`,
      );
    }
    // the branch where it is kept: on GitHub, or (with no GitHub repository) the hub's own
    const remoteTip = await repoGit.tipOf(repoDir, ownRef);
    const clash = await repoGit.refClash(repoDir, branch);
    if (clash !== null) {
      throw new WorktreeError(
        `The branch ${branch} clashes with the branch ${clash}: git cannot hold a branch and a folder of it (like fix and fix/login). Pick another name.`,
      );
    }
    const row = await Worktree.create({
      userId,
      projectId: project.id,
      sessionId,
      branch,
      baseBranch: base,
      path: newWorktreePath(),
      startSha: remoteTip ?? baseTip,
    }).catch((error: unknown) => {
      if (error instanceof UniqueConstraintError) {
        throw new WorktreeError(
          `The branch ${branch} is already checked out in another session's worktree, or this session got one meanwhile. Pick another branch name.`,
        );
      }
      throw error;
    });
    // until the leftover check has read the branch, nothing of it may be deleted
    let ours = false;
    try {
      if (inHub) {
        // a branch already in the hub's repository is checked out as it is, and is never the
        // create's to delete
        ours = remoteTip === null;
        await repoGit.addWorktree(repoDir, row.path, branch, ours ? baseRef : null);
      } else {
        // a local branch of that name left by an earlier worktree: dropped when GitHub has all of
        // it, else kept and the create refused, since checking out over it would take its commits
        const leftover = await repoGit.tipOf(repoDir, `refs/heads/${branch}`);
        const unsaved =
          leftover === null ? 0 : await repoGit.countNotIn(repoDir, leftover, [baseRef, ownRef]);
        if (unsaved > 0) {
          throw new WorktreeError(
            `A local branch ${branch} is left in the hub's repository from an earlier worktree, with ${unsaved} ${unsaved === 1 ? 'commit' : 'commits'} not on GitHub. Pick another branch name; the owner can look at the old one.`,
          );
        }
        if (leftover !== null) await repoGit.dropWorktree(repoDir, row.path, branch);
        ours = true;
        await repoGit.addWorktree(repoDir, row.path, branch, remoteTip === null ? baseRef : ownRef);
        if (remoteTip !== null) await row.update({ pushedSha: remoteTip });
      }
    } catch (error) {
      await abandonCreate(row, repoDir, { keepBranch: !ours });
      throw error;
    }
    publishWorktree(row);
    return row;
  });
};

// A create whose git failed: what it made is cleaned up and the row closed as removed (the local
// branch with it, unless it was there before), or, when the clean-up fails too, the row keeps its
// removalReason for the reconcile pass. Never throws: the create's own error is the one the
// caller gets.
const abandonCreate = async (
  row: Worktree,
  repoDir: string,
  { keepBranch }: { keepBranch: boolean },
): Promise<void> => {
  try {
    await row.update({ removalReason: 'removed' });
    await repoGit.dropWorktree(repoDir, row.path, row.branch, { keepBranch });
    await row.update({ status: 'removed', removedAt: new Date() });
  } catch (cleanup) {
    console.error(`Cleaning up worktree ${row.id} after a failed create failed`, cleanup);
  }
};

// What a removal may throw away: nothing (the default), or exactly what an approval saw.
export interface RemovalLimits {
  // the fingerprint of what the owner approved losing (Loss.fingerprint); left out allows nothing
  approved?: string | null;
  // commits known to be kept elsewhere (a merged pull request's head)
  safe?: Array<string>;
  // true refuses while the session has a run going, starting, or held by a pause to start, checked
  // before the fetch and again right before the delete: every removal but the session's own tool
  // call (which is that run, and moves the session afterwards)
  notWhileRunning?: boolean;
}

/*
 * Removes a worktree for `reason` (see the header). Answers the row in its final status. A row
 * already final is answered as it is. Under the project's lock it fetches the branch from GitHub
 * first; when that fails, only a worktree whose HEAD (or local branch) has no commit beyond its base
 * and no uncommitted change may still go. Throws a WorktreeError, removing nothing, when the
 * worktree holds work `limits` do not cover (the approved fingerprint no longer matching counts),
 * when GitHub could not be asked and that matters, or when its session is running and that is
 * refused, including a run that started while the fetch was out.
 */
export const removeWorktree = async (
  row: Worktree,
  reason: WorktreeRemovalReason,
  limits: RemovalLimits = {},
): Promise<Worktree> => {
  if (row.removedAt !== null) return row;
  if (!isWorktreePath(row.path) || !isRepoPath(repoPath(row.projectId))) {
    throw new Error(`Worktree ${row.id} has a path outside WORKTREES_ROOT`);
  }
  // a turn running, being prepared (a message on its way in) or held by a pause to start later
  const sessionActive = (): boolean =>
    limits.notWhileRunning === true &&
    row.sessionId !== null &&
    (isBusy(row.sessionId) || heldCount(row.sessionId) > 0);
  return withProjectLock(row.projectId, async () => {
    await row.reload();
    if (row.removedAt !== null) return row;
    if (sessionActive()) {
      throw new WorktreeError('Its session has a run going; it was not removed.');
    }
    const fresh = await fetchHeld(row.userId, row.projectId);
    const loss = await assessLoss(row, limits.safe);
    if (!fresh && (loss.beyondBase > 0 || loss.changes > 0 || loss.merging)) {
      throw new WorktreeError(
        `GitHub could not be asked whether the work on ${row.branch} is there; it was not removed.`,
      );
    }
    const approved = limits.approved !== undefined && limits.approved !== null;
    if (loss.lost !== null && (!approved || loss.fingerprint !== limits.approved)) {
      throw new WorktreeError(
        `The worktree on ${row.branch} holds ${loss.lost}${approved ? ', and has changed since that was approved' : ''}; it was not removed.`,
      );
    }
    // The fetch above can take minutes, and a turn may have begun starting meanwhile in this folder.
    // Nothing awaits between this check and the hold: a turn that began before it is caught here,
    // and one that begins after reads the hold (store.ts placeOf) and works in the project's folder.
    if (sessionActive()) {
      throw new WorktreeError(
        'Its session started a run while the removal was checking GitHub; nothing was deleted, and the removal waits until the run ends.',
      );
    }
    const release = holdForRemoval(row.id);
    try {
      // an editor open on it stops, its process gone, before anything is deleted; none opens from
      // the hold on (editor/editors.ts)
      await editors().stopWorktreeEditor(row.id, 'Its worktree was removed');
      const final = row.removalReason ?? reason;
      if (row.removalReason === null) await row.update({ removalReason: final });
      await repoGit.dropWorktree(repoPath(row.projectId), row.path, row.branch);
      await row.update({
        status: final,
        attention: null,
        removedAt: new Date(),
        ...(final === 'merged' && row.mergedAt === null ? { mergedAt: new Date() } : {}),
      });
    } finally {
      release();
    }
    publishWorktree(row);
    return row;
  });
};

// Marks a live worktree as held back, with why; a no-op when it already says exactly that.
export const markAttention = async (row: Worktree, attention: string): Promise<void> => {
  if (row.status === 'needsAttention' && row.attention === attention) return;
  await row.update({ status: 'needsAttention', attention });
  publishWorktree(row);
};

// Puts a held-back worktree back to active once nothing wants it gone any more.
export const clearAttention = async (row: Worktree): Promise<void> => {
  if (row.status !== 'needsAttention') return;
  await row.update({ status: 'active', attention: null });
  publishWorktree(row);
};
