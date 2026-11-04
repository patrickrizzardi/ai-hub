import { createHash } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import { UniqueConstraintError } from 'sequelize';
import Worktree from '../../database/models/Worktree';
import type { WorktreeRemovalReason } from '../../../shared/validation/Worktree';
import { BRANCH_NAME_RULE, isBranchName } from '../../../shared/validation/Worktree';
import { repoGit } from '../git/repoGit';
import type { Identity } from '../git/repoGit';
import { WorktreeError } from './errors';
import { isProtectedBranch, repoInfo } from './github';
import { fetchHeld } from './fetch';
import { withProjectLock } from './lock';
import { isRepoPath, isWorktreePath, newWorktreePath, repoPath, reposRoot } from './paths';
import type { GitProject } from './project';
import { gitTokenOf } from './project';
import { heldCount, isBusy } from '../sessions/turns';
import { holdForRemoval, liveWorktreeOf, publishWorktree } from './store';

/*
 * A worktree from birth to removal (shared/validation/Worktree.ts has the statuses).
 *
 * createWorktree is the one way one is made: for the calling session only (one live worktree per
 * session, which the database holds too), in the session's own project, cloned from GitHub. Under
 * the project's lock it makes the hub's repository if it is not there yet, fetches every branch from
 * GitHub, and checks a new local branch out at the base's tip on GitHub, or, when the branch
 * already exists on GitHub, at that branch's tip, so a session can pick up a branch another
 * session pushed. The default branch and a protected branch are refused: work reaches them through
 * a pull request. So is a name that clashes with an existing branch as a folder of it or one of its
 * folders (refClash), which git could not create. The row is written before git touches the disk; a git failure cleans up what it
 * made and closes the row as removed, or, when the clean-up fails too, leaves the row with its
 * removalReason for the reconcile pass to finish. The caller gets the original error either way.
 *
 * assessLoss says what removing a worktree would throw away: uncommitted changes, a merge in
 * progress, and commits on its HEAD (or, with the folder gone, on its local branch) that are on
 * neither its base nor its own branch as last fetched from GitHub, nor in any of the commits the
 * caller knows are safe (a merged pull request's head). What the hub once pushed counts for nothing
 * on its own: a branch deleted or rewritten on GitHub since makes that work unpushed again.
 *
 * removeWorktree is the one way one goes, whatever the reason. Under the project's lock, right
 * before anything is deleted, it fetches from GitHub and reads the worktree again, and refuses when
 * it holds work the caller did not allow (nothing, unless an approval or the owner pinned exactly
 * the work they saw by its fingerprint, which must still match), when the fetch failed and the
 * worktree has an uncommitted change, a merge in progress or a commit beyond its base, or when the
 * caller asks it not to while the session has a run going. Then it writes the reason
 * (removalReason, the row still live), removes the folder, git's metadata and the local branch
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

export const lossText = ({
  changes,
  merging,
  unpushed,
}: Pick<Loss, 'changes' | 'merging' | 'unpushed'>): string | null => {
  const parts = [
    ...(merging ? ['a merge in progress'] : []),
    ...(changes === 0 ? [] : [`${changes} uncommitted ${changes === 1 ? 'change' : 'changes'}`]),
    ...(unpushed === 0
      ? []
      : [`${unpushed} ${unpushed === 1 ? 'commit' : 'commits'} not pushed to GitHub`]),
  ];
  return parts.length === 0 ? null : parts.join(' and ');
};

// What a worktree holds that is not on GitHub (see the header). `safe` are commits known to be kept.
export const assessLoss = async (row: Worktree, safe: Array<string> = []): Promise<Loss> => {
  const repoDir = repoPath(row.projectId);
  const keep = [remoteRefOf(row.baseBranch), remoteRefOf(row.branch), ...safe];
  const present = await exists(row.path);
  const state = present ? await repoGit.status(repoDir, row.path) : null;
  const head =
    state === null ? await repoGit.tipOf(repoDir, `refs/heads/${row.branch}`) : state.head;
  const unpushedIds = head === null ? [] : await repoGit.commitsNotIn(repoDir, head, keep);
  const beyondBase =
    head === null ? 0 : await repoGit.countNotIn(repoDir, head, [remoteRefOf(row.baseBranch)]);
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
  return { ...loss, lost: lossText(loss), fingerprint };
};

const remoteRefOf = (branch: string): string => `refs/remotes/origin/${branch}`;

export const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

// Who an agent's commits are by: its name, with characters git refuses in a name taken out, and a
// stable address per agent on a domain that receives no mail.
export const agentIdentity = (agentId: number, name: string): Identity => ({
  name: name.replaceAll(/[<>\n\r\0]/g, '').trim() || `agent ${agentId}`,
  email: `agent-${agentId}@noreply.ai-hub.invalid`,
});

const branchRefusal = (what: string, name: string): WorktreeError =>
  new WorktreeError(`${what} "${name}" is not a branch name the hub accepts: ${BRANCH_NAME_RULE}.`);

export interface CreateRequest {
  userId: number;
  sessionId: string;
  project: GitProject;
  branch: string;
  // left out: the repository's default branch
  base: string | undefined;
}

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
  const token = await gitTokenOf(userId);
  const { defaultBranch } = await repoInfo(token, project.slug);
  const base = givenBase ?? defaultBranch;
  if (branch === defaultBranch || branch === base) {
    throw new WorktreeError(
      `The branch cannot be ${branch}: that is the ${branch === defaultBranch ? 'default' : 'base'} branch, which changes only through a pull request. Name a new branch for your work.`,
    );
  }
  if (await isProtectedBranch(token, project.slug, branch)) {
    throw new WorktreeError(
      `The branch ${branch} is protected on GitHub, so it changes only through a pull request. Name a new branch for your work.`,
    );
  }
  const repoDir = repoPath(project.id);
  return withProjectLock(project.id, async () => {
    await mkdir(reposRoot(), { recursive: true });
    await repoGit.ensureRepo(repoDir);
    await repoGit.fetch(repoDir, project.slug, token);
    const baseTip = await repoGit.remoteTip(repoDir, base);
    if (baseTip === null) {
      throw new WorktreeError(`The base branch ${base} does not exist on GitHub.`);
    }
    const remoteTip = await repoGit.remoteTip(repoDir, branch);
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
      // a local branch of that name left by an earlier worktree: dropped when GitHub has all of
      // it, else kept and the create refused, since checking out over it would take its commits
      const leftover = await repoGit.tipOf(repoDir, `refs/heads/${branch}`);
      const unsaved =
        leftover === null
          ? 0
          : await repoGit.countNotIn(repoDir, leftover, [
              `refs/remotes/origin/${base}`,
              `refs/remotes/origin/${branch}`,
            ]);
      if (unsaved > 0) {
        throw new WorktreeError(
          `A local branch ${branch} is left in the hub's repository from an earlier worktree, with ${unsaved} ${unsaved === 1 ? 'commit' : 'commits'} not on GitHub. Pick another branch name; the owner can look at the old one.`,
        );
      }
      if (leftover !== null) await repoGit.dropWorktree(repoDir, row.path, branch);
      ours = true;
      await repoGit.addWorktree(repoDir, row.path, branch, remoteTip === null ? base : branch);
      if (remoteTip !== null) await row.update({ pushedSha: remoteTip });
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
