import { createHash } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import { Op, UniqueConstraintError } from 'sequelize';
import Worktree from '../../database/models/Worktree';
import type { WorktreeRemovalReason } from '../../../shared/validation/Worktree';
import {
  BRANCH_NAME_RULE,
  isBranchName,
  liveWorktreeStatuses,
} from '../../../shared/validation/Worktree';
import { repoGit } from '../git/repoGit';
import type { Identity } from '../git/repoGit';
import { WorktreeError } from './errors';
import { closeGoneHolders, holderRefusal } from './heldBranch';
import type { HolderTools } from './heldBranch';
import { isProtectedBranch, repoInfo } from './github';
import { fetchedPullHead, reviewBranchOf } from './review';
import { fetchHeld, fetchRepo } from './fetch';
import { withProjectLock } from './lock';
import { seedEmptyRepo } from './seedEmpty';
import { refreshShared } from './shared';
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
import { rootOf } from '../editor/place';
import { holdForRemoval, liveWorktreeOf, publishWorktree } from './store';
import { sandboxCwdOf } from '../sandbox/worktreeMount';

/*
 * A worktree from birth to removal (shared/validation/Worktree.ts has the statuses).
 *
 * createWorktree is the one way a session's is made: for the calling session only (one live
 * worktree per session, which the database holds too), in the session's own project. In a project
 * on GitHub, under the project's lock it makes the hub's repository if it is not there yet, fetches
 * every branch from GitHub (fetch.ts fetchRepo, which refreshes the shared folder too), and checks
 * a new local branch out at the base's tip on GitHub, or, when the branch already exists on GitHub,
 * at that branch's tip, so a session can pick up a branch another session pushed. The default
 * branch and a protected branch are refused: work reaches them through a pull request. A project
 * given a GitHub repository that was still empty (projects/attach.ts), or made from one, starts its
 * worktrees from the hub's own default branch until the first push publishes it (project.ts
 * unpublishedDefault); one made from an empty repository has no commit yet, so the create gives it
 * the start seedEmpty.ts describes first. In a
 * project with no GitHub repository the hub's repository is where its branches live: the base is
 * always its default branch, a branch already there is checked out as it is (so a session picks up
 * one an earlier worktree or the conversion left), and a new one starts at the default branch's
 * tip; its work lands on the default branch through git_merge. Either way a name that clashes with
 * an existing branch as a folder of it or one of its folders (refClash), which git could not
 * create, is refused. The row is written before git touches the disk; a git failure cleans up what
 * it made and closes the row as removed, or, when the clean-up fails too, leaves the row with its
 * removalReason for the reconcile pass to finish. The caller gets the original error either way.
 *
 * createOwnerWorktree makes one of the owner's own (kind owner, no session) the same way, from the
 * same base, under the same lock: the hub picks its branch (ownerBranchName, with -2, -3 and on
 * while the name is taken by any branch, local or on GitHub, or a live worktree), and it always
 * starts as a new branch at the base's tip. Only the owner pushes it (ownerPublish.ts); its commits
 * count as unsaved until GitHub has them or the owner removes it.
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
 * caller asks it not to while the session has a run going. Then it holds the worktree (no editor
 * opens on a held one), writes the reason (removalReason, the row still live), removes the folder,
 * git's metadata and the local branch (git/repoGit.ts dropWorktree, each step a no-op once done),
 * and marks the row with that final status. The project's editor, if one is open, is not stopped:
 * a read-only root drops from its workspace live (editor/editors.ts worktreeRemoved), and a
 * read-write one (the owner's, or an agent's unlocked) is first taken out by a restart of the
 * editor without it (detachRoot), after which the worktree is judged once more, so a file saved
 * while the first judgement ran refuses the removal like any unsaved work. A crash in
 * between leaves a live row with its reason set, which the reconcile pass finishes only through
 * this same removal, so only if nothing would be lost by then.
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
  const reviewing = row.reviewPull !== null;
  const unpushedIds =
    head === null || reviewing ? [] : await repoGit.commitsNotIn(repoDir, head, keep);
  const beyondBase =
    head === null || reviewing ? 0 : await repoGit.countNotIn(repoDir, head, [baseRef]);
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

// Whether `path` is there. False only when it is not (ENOENT); any other failure to read it (a
// mount gone bad, a permission) is thrown, so nothing that closes a row or deletes a branch on
// "gone" (the reconcile pass, a project's delete) acts on a path it could not read.
export const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    },
  );

// What a session is told once its new worktree is where it works: after worktree_create, or as
// the first message of a session dispatch_agent started in one (sessions/dispatch.ts).
const landsText = (project: RepoProject, row: Worktree): string =>
  project.github === null
    ? `git_commit commits it and git_merge lands it on ${row.baseBranch}`
    : 'the git tools commit and push it';

export const worktreeReadyText = (project: RepoProject, row: Worktree): string => {
  const lands = landsText(project, row);
  return `Your worktree on the branch ${row.branch} (from ${row.baseBranch}) is ready at ${sandboxCwdOf(row.path)}, and from this message on you work in it: your files there, git status, diff and log read it, and ${lands}. Its dependencies are not installed: run the project's install (bun install, npm install or the like) before you build or test.`;
};

// What a session is told when it took over a replaced session's worktree (sessions/worktreeHandoff.ts):
// the same folder, uncommitted changes and untracked and ignored files (a build cache, installed
// dependencies) kept.
export const worktreeTakenOverText = (
  project: RepoProject,
  row: Worktree,
  replacedSessionId: string,
): string =>
  `You took over the worktree of session ${replacedSessionId}, which no longer holds it: the branch ${row.branch} (from ${row.baseBranch}) at ${sandboxCwdOf(row.path)}, as it was left, uncommitted changes and untracked and ignored files (a build cache such as target/, installed dependencies such as node_modules/) included. From this message on you work in it: your files there, git status, diff and log read it, and ${landsText(project, row)}.`;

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

export const branchRefusal = (what: string, name: string): WorktreeError =>
  new WorktreeError(`${what} "${name}" is not a branch name the hub accepts: ${BRANCH_NAME_RULE}.`);

export interface CreateRequest {
  userId: number;
  sessionId: string;
  project: RepoProject;
  branch: string;
  // left out: the repository's default branch
  base: string | undefined;
}

// What a create starts from, worked out before the lock: the base, the project's default branch,
// and for a project on GitHub the token the fetch uses.
interface CreatePlan {
  base: string;
  defaultBranch: string;
  token: string | null;
}

const planOnGithub = async (
  userId: number,
  project: RepoProject,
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
      `The base branch ${givenBase} cannot be used: the project's ${unpublished} is not on GitHub yet, so a worktree starts from ${unpublished}, the hub's own default branch, which the first git_push publishes to GitHub; leave base out or name ${unpublished}.`,
    );
  }
  return { base: givenBase ?? defaultBranch, defaultBranch, token };
};

const notConverted = (name: string): string =>
  `The project ${name} has no GitHub repository and its branches have not been moved into the hub's own repository yet, so no worktree can be made. The owner has to run the workspace conversion first.`;

const planInHub = async (
  project: RepoProject,
  givenBase: string | undefined,
): Promise<CreatePlan> => {
  const repoDir = repoPath(project.id);
  const base =
    project.hubCheckout && (await repoGit.hasRepo(repoDir))
      ? await repoGit.localDefault(repoDir)
      : null;
  if (base === null || (await repoGit.tipOf(repoDir, `refs/heads/${base}`)) === null) {
    throw new WorktreeError(notConverted(project.name));
  }
  if (givenBase !== undefined && givenBase !== base) {
    throw new WorktreeError(
      `The base branch ${givenBase} cannot be used: in a project with no GitHub repository a worktree starts from the default branch ${base}, where git_merge lands its work; leave base out or name ${base}.`,
    );
  }
  return { base, defaultBranch: base, token: null };
};

const planOf = async (
  userId: number,
  project: RepoProject,
  givenBase: string | undefined,
): Promise<CreatePlan> =>
  project.github === null
    ? planInHub(project, givenBase)
    : planOnGithub(userId, project, givenBase);

// An agent's branch may not be one that changes only through a merge: the default branch, the
// base, or (on GitHub) a protected one.
const refuseMergeOnly = async (
  project: RepoProject,
  branch: string,
  { base, defaultBranch, token }: CreatePlan,
): Promise<void> => {
  if (project.github === null) {
    if (branch === base) {
      throw new WorktreeError(
        `The branch cannot be ${branch}: that is the default branch, which changes only through git_merge. Name a new branch for your work.`,
      );
    }
    return;
  }
  if (branch === defaultBranch || branch === base) {
    throw new WorktreeError(
      `The branch cannot be ${branch}: that is the ${branch === defaultBranch ? 'default' : 'base'} branch, which changes only through a pull request. Name a new branch for your work.`,
    );
  }
  if (token !== null && (await isProtectedBranch(token, project.github.slug, branch))) {
    throw new WorktreeError(
      `The branch ${branch} is protected on GitHub, so it changes only through a pull request. Name a new branch for your work.`,
    );
  }
};

// Under the project's lock: the hub's repository, made if it is not there yet and fetched, and the
// base's tip, read after the fetch (a GitHub repository that got its first branch meanwhile is the
// base). A GitHub repository with no branch that the hub has no commit for either is given the
// start seedEmpty.ts describes, and the plan is made again from it, since the base is then the
// hub's own main and not what GitHub names as its default.
const baseUnderLock = async (
  project: RepoProject,
  planned: CreatePlan,
  replan: () => Promise<CreatePlan>,
): Promise<{ repoDir: string; baseRef: string; baseTip: string; plan: CreatePlan }> => {
  const repoDir = repoPath(project.id);
  await mkdir(reposRoot(), { recursive: true });
  await repoGit.ensureRepo(repoDir);
  await fetchRepo(project, planned.token);
  let plan = planned;
  if (project.github !== null && (await seedEmptyRepo(project, HUB_IDENTITY))) {
    await refreshShared(project);
    plan = await replan();
  }
  const baseRef = await baseRefOf(project, plan.base);
  const baseTip = await repoGit.tipOf(repoDir, baseRef);
  if (baseTip === null) {
    throw new WorktreeError(
      project.github === null
        ? notConverted(project.name)
        : `The base branch ${plan.base} does not exist on GitHub.`,
    );
  }
  return { repoDir, baseRef, baseTip, plan };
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
  const planned = await planOf(userId, project, givenBase);
  await refuseMergeOnly(project, branch, planned);
  const ownRef = branchRefOf(project, branch);
  const keptBecause = await closeGoneHolders(
    { userId, projectId: project.id, branch },
    holderTools,
  );
  return withProjectLock(project.id, async () => {
    const { repoDir, baseRef, baseTip, plan } = await baseUnderLock(project, planned, async () =>
      planOf(userId, project, givenBase),
    );
    // the start made under the lock changes the default branch the branch is judged against
    if (plan !== planned) await refuseMergeOnly(project, branch, plan);
    const { base } = plan;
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
    }).catch(async (error: unknown) => {
      if (error instanceof UniqueConstraintError) {
        throw await holderRefusal(
          { userId, projectId: project.id, branch },
          holderTools,
          keptBecause,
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
    await editors().worktreeAdded(project.id, rootOf(row));
    return row;
  });
};

export const reviewReadyText = (
  row: Pick<Worktree, 'branch' | 'baseBranch' | 'path' | 'reviewPull'>,
): string =>
  `Your read-only review worktree of pull request #${row.reviewPull} on the branch ${row.branch} (the pull request's head, against its base ${row.baseBranch}) is ready at ${sandboxCwdOf(row.path)}, and from this message on you work in it: your files there, git status, diff and log read it, and git_commit commits there. Nothing in it can be pushed, turned into a pull request or merged. Its dependencies are not installed: run the project's install (bun install, npm install or the like) before you build or test.`;

export interface ReviewRequest {
  userId: number;
  sessionId: string;
  project: RepoProject;
  pullNumber: number;
}

export const createReviewWorktree = async ({
  userId,
  sessionId,
  project,
  pullNumber,
}: ReviewRequest): Promise<Worktree> => {
  const github = asGithub(project);
  const live = await liveWorktreeOf(userId, sessionId);
  if (live !== null) {
    throw new WorktreeError(
      `This session already has a worktree, on branch ${live.branch}. One session has one worktree: remove it first (worktree_remove), or keep working in it.`,
    );
  }
  const token = await gitTokenOf(userId);
  const branch = reviewBranchOf(pullNumber);
  return withProjectLock(project.id, async () => {
    const repoDir = repoPath(project.id);
    await mkdir(reposRoot(), { recursive: true });
    await repoGit.ensureRepo(repoDir);
    await fetchRepo(project, token);
    const { pull, head } = await fetchedPullHead(repoDir, {
      slug: github.github.slug,
      token,
      pullNumber,
    });
    const clash = await repoGit.refClash(repoDir, branch);
    if (clash !== null) {
      throw new WorktreeError(
        `The branch ${branch} clashes with the branch ${clash}: git cannot hold a branch and a folder of it. Remove or rename that branch first.`,
      );
    }
    const leftover = await repoGit.tipOf(repoDir, `refs/heads/${branch}`);
    const row = await Worktree.create({
      userId,
      projectId: project.id,
      sessionId,
      branch,
      baseBranch: pull.baseRef,
      path: newWorktreePath(),
      startSha: head,
      reviewPull: pullNumber,
    }).catch((error: unknown) => {
      if (error instanceof UniqueConstraintError) {
        throw new WorktreeError(
          `The branch ${branch} is already checked out in another session's worktree, or this session got one meanwhile. Pull request #${pullNumber} is being reviewed elsewhere.`,
        );
      }
      throw error;
    });
    try {
      if (leftover !== null) await repoGit.dropWorktree(repoDir, row.path, branch);
      await repoGit.addWorktree(repoDir, row.path, branch, head);
    } catch (error) {
      await abandonCreate(row, repoDir, { keepBranch: false });
      throw error;
    }
    publishWorktree(row);
    await editors().worktreeAdded(project.id, rootOf(row));
    return row;
  });
};

const LIVE = [...liveWorktreeStatuses];
const MAX_OWNER_SUFFIX = 100;

const slugOf = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

// The branch a worktree of the owner's is named after: the owner's first name and the project's
// name, lowercased, joined by dashes ("Patrick" and "Shop": patrick-shop).
export const ownerBranchName = (ownerName: string, projectName: string): string =>
  `${slugOf(ownerName.trim().split(/\s+/)[0] ?? '') || 'owner'}-${slugOf(projectName) || 'project'}`;

// Whether `name` is in use: a local branch, a branch on GitHub as last fetched, a branch git could
// not hold beside it (refClash), or a live worktree's.
const branchTaken = async (repoDir: string, projectId: number, name: string): Promise<boolean> =>
  (await repoGit.tipOf(repoDir, `refs/heads/${name}`)) !== null ||
  (await repoGit.tipOf(repoDir, `refs/remotes/origin/${name}`)) !== null ||
  (await repoGit.refClash(repoDir, name)) !== null ||
  (await Worktree.count({ where: { projectId, branch: name, status: { [Op.in]: LIVE } } })) > 0;

export interface OwnerCreateRequest {
  userId: number;
  project: RepoProject;
  // the owner's name, which the branch is named after
  ownerName: string;
  // left out: the project's default branch
  base: string | undefined;
}

// A worktree of the owner's own (see the header). Answers the new row, pushed to the owner's
// clients as well.
export const createOwnerWorktree = async ({
  userId,
  project,
  ownerName,
  base: givenBase,
}: OwnerCreateRequest): Promise<Worktree> => {
  if (givenBase !== undefined && !isBranchName(givenBase)) {
    throw branchRefusal('The base branch', givenBase);
  }
  const planned = await planOf(userId, project, givenBase);
  const stem = ownerBranchName(ownerName, project.name);
  return withProjectLock(project.id, async () => {
    const { repoDir, baseRef, baseTip, plan } = await baseUnderLock(project, planned, async () =>
      planOf(userId, project, givenBase),
    );
    let branch: string | null = null;
    for (let suffix = 1; branch === null && suffix <= MAX_OWNER_SUFFIX; suffix += 1) {
      const name = suffix === 1 ? stem : `${stem}-${suffix}`;
      if (!(await branchTaken(repoDir, project.id, name))) branch = name;
    }
    if (branch === null) {
      throw new WorktreeError(
        `Every branch name from ${stem} to ${stem}-${MAX_OWNER_SUFFIX} is taken in this project. Remove some of your worktrees first.`,
      );
    }
    const row = await Worktree.create({
      userId,
      projectId: project.id,
      sessionId: null,
      kind: 'owner',
      branch,
      baseBranch: plan.base,
      path: newWorktreePath(),
      startSha: baseTip,
    });
    try {
      // a new branch, which nothing else held: a failure takes it away again
      await repoGit.addWorktree(repoDir, row.path, branch, baseRef);
    } catch (error) {
      await abandonCreate(row, repoDir, { keepBranch: false });
      throw error;
    }
    publishWorktree(row);
    await editors().worktreeAdded(project.id, rootOf(row));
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
// A removal refused for work the caller did not allow, with what that work is now.
export class LossRefused extends WorktreeError {
  readonly loss: Loss;

  constructor(message: string, loss: Loss) {
    super(message);
    this.loss = loss;
  }
}

// Refuses a removal of `row` that `loss` would make but `limits` do not allow; `fresh` is whether
// GitHub was asked.
const refuseLossNotAllowed = (
  row: Worktree,
  loss: Loss,
  fresh: boolean,
  limits: RemovalLimits,
): void => {
  if (!fresh && (loss.beyondBase > 0 || loss.changes > 0 || loss.merging)) {
    throw new WorktreeError(
      `GitHub could not be asked whether the work on ${row.branch} is there; it was not removed.`,
    );
  }
  const approved = limits.approved !== undefined && limits.approved !== null;
  if (loss.lost !== null && (!approved || loss.fingerprint !== limits.approved)) {
    throw new LossRefused(
      `The worktree on ${row.branch} holds ${loss.lost}${approved ? ', and has changed since that was approved' : ''}; it was not removed.`,
      loss,
    );
  }
};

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
    refuseLossNotAllowed(row, await assessLoss(row, limits.safe), fresh, limits);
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
      // A read-write root is taken out of the project's editor first (a restart without it, its old
      // process gone), so nothing the editor holds can save into the folder after the second look
      // below and before the delete; what it saved while the first look ran is seen by the second.
      if (await editors().detachRoot(row.projectId, row.id)) {
        refuseLossNotAllowed(row, await assessLoss(row, limits.safe), fresh, limits);
      }
      const final = row.removalReason ?? reason;
      if (row.removalReason === null) await row.update({ removalReason: final });
      await repoGit.dropWorktree(repoPath(row.projectId), row.path, row.branch);
      await row.update({
        status: final,
        attention: null,
        removedAt: new Date(),
        ...(final === 'merged' && row.mergedAt === null ? { mergedAt: new Date() } : {}),
      });
      // the project's editor, if one is open, drops the root from its workspace live and keeps
      // running (editor/editors.ts); none opens on the worktree from the hold on
      await editors().worktreeRemoved(row.projectId, row.id);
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

const holderTools: HolderTools = { exists, assessLoss, removeWorktree };
