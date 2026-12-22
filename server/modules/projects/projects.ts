import { mkdir, rm } from 'node:fs/promises';
import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import BoardPlan from '../../database/models/BoardPlan';
import LessonPlan from '../../database/models/LessonPlan';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceInstance from '../../database/models/ServiceInstance';
import { serviceAttachments } from '../services/services';
import Project from '../../database/models/Project';
import Secret from '../../database/models/Secret';
import type { AgentSummary } from '../../../shared/validation/Agent';
import {
  GitApprovalsSchema,
  GitApprovalsUpdateSchema,
  VerifyFailLimitUpdateSchema,
  ProjectInputSchema,
  ProjectUpdateSchema,
} from '../../../shared/validation/Project';
import type { GitApprovals } from '../../../shared/validation/Project';
import { findAgentSummaries } from '../library/agents';
import { LibraryError } from '../library/errors';
import { projectAgentIds } from './agentAccess';
import { publishRowUpdated } from '../library/rowUpdated';
import { GitError } from '../git/errors';
import { repoGit } from '../git/repoGit';
import { SecretsError } from '../secrets/errors';
import { readSecret } from '../secrets/store';
import Worktree from '../../database/models/Worktree';
import { liveWorktreeStatuses } from '../../../shared/validation/Worktree';
import { WorktreeError } from '../worktrees/errors';
import { seedEmptyRepo } from '../worktrees/seedEmpty';
import { fetchRepo } from '../worktrees/fetch';
import { assessLoss, exists, HUB_IDENTITY, removeWorktree } from '../worktrees/lifecycle';
import { withProjectLock } from '../worktrees/lock';
import { repoPath, reposRoot } from '../worktrees/paths';
import { repoProjectFrom } from '../worktrees/project';
import { syncShared } from '../worktrees/shared';
import ProjectToolchain from '../../database/models/ProjectToolchain';
import { removeProjectCaches } from '../toolchains/launch';
import { publishToolchains } from '../toolchains/settings';
import { removeProjectEditorData } from '../editor/editors';
import { newWorkspacePath, projectsRoot, removeWorkspace } from './workspace';

/*
 * A user's projects: every way to read and write them, shaped like library/rules.ts (see there
 * for how ownership, validation and errors work). Every function takes the caller's userId and
 * filters on it, so a project that belongs to someone else is a 'notFound', the same as one that
 * does not exist.
 *
 * Every project is made on the hub's layout (hubCheckout, migration 74): a hub-owned repository
 * (WORKTREES_ROOT/.repos/<id>.git) holds its branches, and its workspace is the hub's read-only
 * checkout of the default branch (worktrees/shared.ts), where every session with no worktree of its
 * own runs. saveProject with no githubUrl makes both before answering: the repository with one
 * empty first commit on main by the hub (so a worktree has a branch to start from), no remote, the
 * workspace checked out of it, and a row that is 'ready'. With a githubUrl it inserts the row at once
 * with status 'cloning' and answers; the clone (a fetch of every branch into the hub's repository,
 * then the checkout, and for a repository with no commit the start seedEmpty.ts gives it) runs after the response (runClone),
 * and when it ends the row becomes 'ready', or 'failed' with fixed text, and the finished row is
 * pushed to the owner as a "row updated" message (library/rowUpdated.ts), as
 * .claude/rules/transport-and-state.md has it. A project is launched in only once it is 'ready'
 * (launch.ts). A clone that fails removes the directory it made, clears the row's path (or keeps
 * it, when the directory cannot be removed, so a delete retries) and leaves the failed row for the
 * user to see and delete; a server that stops mid-clone leaves a 'cloning' row, which
 * failInterruptedClones turns into 'failed' at the next start, one project at a time, so one
 * that cannot be cleaned up never stops the server starting. A clone runs on the user's own GitHub
 * token from the secrets store (readSecret, which stamps its lastUsedAt): a user with none is
 * refused before the row is written, with what to do about it (NO_GIT_TOKEN). The API cannot take
 * the token away while the clone waits (secrets/store.ts refuses to delete it while any project has
 * a GitHub address, the cloning one included); a token gone anyway by the time the clone reads it
 * (a row deleted around the API) fails the clone with the same text. Running git belongs to the git
 * module (git/repoGit.ts); this module decides where the workspace goes and what the row holds. The
 * directory is PROJECTS_ROOT/<uuid> (workspace.ts), so the row carries its path from the first
 * insert. A failed clone takes its hub repository with it.
 * The row is a single INSERT, atomic by itself, so no transaction wraps the clone: one would only
 * hold a database connection open for as long as the clone takes. A local project that fails
 * leaves no directory and no row.
 *
 * Where a project lives is fixed at creation, except that one with no GitHub repository can be
 * given one later (attach.ts), and never moved or detached after that; an update renames it or
 * changes its one-line description, a description left out of the body staying as stored. Which of
 * its agents' gated git actions wait for the owner (gitApprovals; worktrees/gated.ts) changes only
 * through updateGitApprovals, the owner's REST call: an agent's write_project request passes only
 * the name and description, so no agent can turn a switch. A delete removes the row
 * and the workspace directory in one transaction, so a directory that cannot be removed keeps the
 * row and the delete can be retried. A project whose worktrees hold work GitHub lacks is refused,
 * naming them; clean ones go first (clearWorktrees). Deleting a project also detaches it from every agent (the
 * agentProjects link cascades).
 */

export const findAllProjects = async (userId: number): Promise<Array<Project>> =>
  Project.findAll({ where: { userId }, order: [['name', 'ASC']] });

export const findProject = async (userId: number, id: number): Promise<Project> => {
  const project = await Project.findOne({ where: { id, userId } });
  if (project === null) throw new LibraryError('No such project', 'notFound');
  return project;
};

const CLONE_FAILED =
  'Could not clone that repository. Check the address, and that your GitHub token in Settings › Secrets can read it.';

const failureText = (error: unknown): string => {
  if (!(error instanceof GitError)) return 'The clone failed';
  return error.kind === 'noToken' ? error.message : CLONE_FAILED;
};

const removeHubRepository = async (projectId: number): Promise<boolean> => {
  try {
    await rm(repoPath(projectId), { recursive: true, force: true });
    return true;
  } catch (error) {
    console.error(`Removing the hub repository of failed project ${projectId} failed`, error);
    return false;
  }
};

// A failed clone's half-made directory, removed; false when it could not be, and the row then keeps
// its path, so deleting the project retries the removal (as failInterruptedClones does).
const clearFailedClone = async (
  projectId: number,
  workspacePath: string | null,
): Promise<boolean> => {
  if (workspacePath === null) return true;
  try {
    await removeWorkspace(workspacePath);
    return true;
  } catch (error) {
    console.error(`Removing the directory of failed clone ${projectId} failed`, error);
    return false;
  }
};

// Ends a clone: records the outcome on the row, if it is still there and still cloning (a delete
// during the clone removed it, and the directory is cleaned up either way), then pushes the row.
// A directory that cannot be removed never keeps the row on 'cloning': the row is marked failed.
const finishClone = async (project: Project, error: unknown): Promise<void> => {
  const failed = error !== undefined;
  const { id, userId, workspacePath } = project;
  const cleared = failed && (await clearFailedClone(id, workspacePath));
  const [count, [updated]] = await Project.update(
    failed
      ? {
          status: 'failed',
          failure: failureText(error),
          ...(cleared ? { workspacePath: null } : {}),
        }
      : { status: 'ready' },
    { where: { id, userId, status: 'cloning' }, returning: true },
  );
  if (count === 0 || updated === undefined) {
    // deleted while it ran: nothing to report, and a finished clone has no row to belong to
    if (!failed && workspacePath !== null) await removeWorkspace(workspacePath);
    return;
  }
  publishRowUpdated(userId, {
    type: 'rowUpdated',
    kind: 'project',
    row: updated.get({ plain: true }),
  });
};

const NO_GIT_TOKEN =
  'Cloning from GitHub needs your GitHub token. Add it in Settings › Secrets, then add the project again.';

const noGitToken = (): GitError => new GitError(NO_GIT_TOKEN, 'noToken');

// The user's GitHub token, for one clone; a user with none gets NO_GIT_TOKEN.
const gitToken = async (userId: number): Promise<string> => {
  try {
    return await readSecret(userId, { kind: 'git' });
  } catch (error) {
    if (error instanceof SecretsError && error.kind === 'notFound') throw noGitToken();
    throw error;
  }
};

/*
 * The project's hub repository, made if it is not there yet, and its workspace checked out of it:
 * fetched from GitHub with `token`, or, with none, given its first commit. A clone runs it without
 * the project's lock, which a delete takes: nothing else runs git on a project while it is
 * 'cloning' (no session launches in it, and the refreshes and the reconcile pass read 'ready' ones
 * only), and a delete must not wait for a clone that can take minutes (finishClone cleans up after
 * one that lost its row). A project with no GitHub address is 'ready' from its insert, so its
 * caller holds the lock around this.
 */
const makeCheckout = async (project: Project, token: string | null): Promise<void> => {
  const repoDir = repoPath(project.id);
  const folder = project.workspacePath;
  if (folder === null) throw new Error(`Project ${project.id} has no workspace to check out into`);
  await mkdir(reposRoot(), { recursive: true });
  await mkdir(projectsRoot(), { recursive: true });
  await repoGit.ensureRepo(repoDir);
  const view = repoProjectFrom(project);
  if (view.github === null) {
    await repoGit.commitFolder(repoDir, {
      folder,
      branch: 'main',
      by: HUB_IDENTITY,
      message: 'Start the project',
    });
    await repoGit.setLocalDefault(repoDir, 'main');
  } else {
    await fetchRepo(view, token);
    // a GitHub repository with no commit gets the start a project with none gets (seedEmpty.ts)
    await seedEmptyRepo(view, HUB_IDENTITY);
  }
  await syncShared(view);
};

const runClone = async (project: Project): Promise<void> => {
  try {
    const token = await gitToken(project.userId);
    await makeCheckout(project, token);
  } catch (error) {
    if (!(error instanceof GitError)) console.error(`Cloning project ${project.id} failed`, error);
    await removeHubRepository(project.id);
    await finishClone(project, error);
    return;
  }
  await finishClone(project, undefined);
};

// What a local create that failed leaves is removed step by step, each step on its own: one that
// fails is logged and never hides the error that failed the create or skips the steps after it. A
// row that cannot be deleted is marked failed instead, so the owner sees it and can delete it (a
// local project keeps its path: the table requires a GitHub address or a path).
const abandonLocalProject = async (
  project: Project | null,
  workspacePath: string,
): Promise<void> => {
  let rowGone = project === null;
  if (project !== null) {
    await removeHubRepository(project.id);
    try {
      await project.destroy();
      rowGone = true;
    } catch (error) {
      console.error(`Removing the row of failed project ${project.id} failed`, error);
    }
  }
  try {
    await removeWorkspace(workspacePath);
  } catch (error) {
    console.error(`Removing the directory of failed project ${workspacePath} failed`, error);
  }
  if (!rowGone && project !== null) {
    await project
      .update({ status: 'failed', failure: 'The project could not be created' })
      .catch((error: unknown) => {
        console.error(`Marking failed project ${project.id} failed did not work`, error);
      });
  }
};

export const saveProject = async (userId: number, input: unknown): Promise<Project> => {
  const { name, description, githubUrl } = v.parse(ProjectInputSchema, input);
  const workspacePath = newWorkspacePath();
  if (githubUrl !== undefined) {
    if ((await Secret.count({ where: { userId, kind: 'git' } })) === 0) throw noGitToken();
    const project = await Project.create({
      userId,
      name,
      description,
      githubUrl,
      workspacePath,
      status: 'cloning',
      hubCheckout: true,
    });
    // after the response: nothing awaits it, and runClone reports its own end
    void runClone(project).catch((error: unknown) => {
      console.error(`Finishing the clone of project ${project.id} failed`, error);
    });
    return project;
  }
  await mkdir(projectsRoot(), { recursive: true });
  // not recursive: it fails rather than reuse a directory that already exists
  await mkdir(workspacePath);
  let project: Project | null = null;
  try {
    project = await Project.create({
      userId,
      name,
      description,
      githubUrl: null,
      workspacePath,
      hubCheckout: true,
    });
    const made = project;
    await withProjectLock(made.id, async () => makeCheckout(made, null));
    return project;
  } catch (error) {
    await abandonLocalProject(project, workspacePath);
    throw error;
  }
};

// At start, before anything is served: a project still 'cloning' lost its clone with the process
// that ran it. Marks it failed and removes the half-made directory, so the user can delete it.
// Each project is handled on its own: a directory that cannot be removed is logged, the project
// is still marked failed (and keeps its path, so deleting it retries the removal) and the rest
// carry on, because a throw here stops the server from starting, on every start after.
export const failInterruptedClones = async (): Promise<number> => {
  const stuck = await Project.findAll({ where: { status: 'cloning' } });
  let failed = 0;
  for (const project of stuck) {
    try {
      let cleared = true;
      if (project.workspacePath !== null) {
        try {
          await removeWorkspace(project.workspacePath);
        } catch (error) {
          cleared = false;
          console.error(`Removing the directory of interrupted clone ${project.id} failed`, error);
        }
      }
      await removeHubRepository(project.id);
      await Project.update(
        {
          status: 'failed',
          failure: 'The server stopped during the clone',
          ...(cleared ? { workspacePath: null } : {}),
        },
        { where: { id: project.id } },
      );
      failed += 1;
    } catch (error) {
      console.error(`Marking interrupted clone ${project.id} failed did not work`, error);
    }
  }
  return failed;
};

// The REST update, and an approved write_project request inside the approval's transaction
// (library/changeKinds.ts).
export const updateProject = async (
  userId: number,
  id: number,
  input: unknown,
  transaction?: Transaction,
): Promise<Project> => {
  const { name, description } = v.parse(ProjectUpdateSchema, input);
  // a description left out of the body stays as stored
  const fields = { name, ...(description === undefined ? {} : { description }) };
  const [count, [updated]] = await Project.update(fields, {
    where: { id, userId },
    returning: true,
    ...(transaction === undefined ? {} : { transaction }),
  });
  if (count === 0 || updated === undefined) throw new LibraryError('No such project', 'notFound');
  return updated;
};

/*
 * The owner's change to which gated git actions wait for them (PUT /projects/:id/git-approvals):
 * the switches named are set, the rest kept, under a row lock, so two switches flipped at once both
 * land. Answers the full row.
 */
export const updateGitApprovals = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<Project> => {
  const patch = v.parse(GitApprovalsUpdateSchema, input);
  return sequelize.transaction(async (transaction) => {
    const project = await Project.findOne({
      where: { id, userId },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (project === null) throw new LibraryError('No such project', 'notFound');
    const named = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    const gitApprovals: GitApprovals = v.parse(GitApprovalsSchema, {
      ...project.gitApprovals,
      ...named,
    });
    return project.update({ gitApprovals }, { transaction });
  });
};

export const updateVerifyFailLimit = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<Project> => {
  const { limit } = v.parse(VerifyFailLimitUpdateSchema, input);
  const [count, [updated]] = await Project.update(
    { verifyFailLimit: limit },
    { where: { id, userId }, returning: true },
  );
  if (count === 0 || updated === undefined) throw new LibraryError('No such project', 'notFound');
  return updated;
};

/*
 * Before a project goes: its live worktrees (worktrees/), whose rows the delete cascades and whose
 * folders and hub repository the reconcile sweep then removes. One holding work kept nowhere else
 * (not on GitHub, or not merged into its base in a project with no GitHub repository) refuses the
 * delete, each named with what it holds; clean ones are removed first, through the
 * worktrees' own removal (which fetches and checks again under the project's lock).
 */
const clearWorktrees = async (userId: number, id: number, onGithub: boolean): Promise<void> => {
  const live = await Worktree.findAll({
    where: { userId, projectId: id, status: { [Op.in]: [...liveWorktreeStatuses] } },
  });
  if (live.length === 0) return;
  const holding: Array<string> = [];
  for (const row of live) {
    const { lost } = (await exists(repoPath(id))) ? await assessLoss(row) : { lost: null };
    if (lost !== null) holding.push(`the worktree on ${row.branch} holds ${lost}`);
  }
  if (holding.length > 0) {
    throw new LibraryError(
      onGithub
        ? `This project's worktrees hold work that is not on GitHub: ${holding.join('; ')}. Push it, or remove those worktrees, then delete the project.`
        : `This project's worktrees hold work not merged into their base: ${holding.join('; ')}. Deleting a project with no GitHub repository removes its hub repository with every branch, so keep what matters elsewhere, remove those worktrees, then delete the project.`,
      'conflict',
    );
  }
  for (const row of live) {
    try {
      await removeWorktree(row, 'removed', { notWhileRunning: true });
    } catch (error) {
      if (error instanceof WorktreeError) throw new LibraryError(error.message, 'conflict');
      throw error;
    }
  }
};

// Whether the project has any service attachment or instance of its own: only then is the services
// module (and its daemon) reached by a delete.
const hasServices = async (projectId: number): Promise<boolean> =>
  (await ServiceAttachment.count({ where: { projectId } })) > 0 ||
  (await ServiceInstance.count({ where: { projectId } })) > 0;

/*
 * Refuses the delete of a project that still has a plan that is not cancelled: every plan belongs
 * to a project (migration 93), and its key refuses the delete, so the owner moves each such plan to
 * another project first. A cancelled plan (archive_plan) is out of every list and has no open card,
 * so it does not refuse the delete; deleteCancelledPlans removes it with the project. Asked once
 * before anything of the project is removed, and again inside the delete's transaction after the
 * project's row lock, which a plan's create waits on, so a plan made in between refuses it too.
 */
const assertNoLivePlans = async (
  userId: number,
  projectId: number,
  transaction: Transaction | null = null,
): Promise<void> => {
  const plans = await BoardPlan.count({
    where: { projectId, userId, status: { [Op.ne]: 'cancelled' } },
    transaction,
  });
  if (plans === 0) return;
  throw new LibraryError(
    `This project has ${plans === 1 ? 'a plan' : `${plans} plans`}, and every plan belongs to a project, so it was kept. Move ${plans === 1 ? 'the plan' : 'each plan'} to another project first, then delete it again.`,
    'conflict',
  );
};

const deleteCancelledPlans = async (
  userId: number,
  projectId: number,
  transaction: Transaction,
): Promise<void> => {
  const cancelled = await BoardPlan.findAll({
    where: { projectId, userId, status: 'cancelled' },
    attributes: ['id'],
    transaction,
  });
  if (cancelled.length === 0) return;
  const planIds = cancelled.map(({ id }) => id);
  await LessonPlan.destroy({ where: { userId, planId: { [Op.in]: planIds } }, transaction });
  await BoardPlan.destroy({ where: { userId, id: { [Op.in]: planIds } }, transaction });
};

/*
 * A project with a plan that is not cancelled is refused first (assertNoLivePlans), before
 * anything of it is removed. Then,
 * under the project's lock, which a worktree's create holds from before its row is made until it is
 * done (worktrees/lifecycle.ts), so a worktree made since clearWorktrees looked is counted here and
 * refuses the delete, rather than losing its row to the cascade while its folder stays. That check
 * comes first, so a delete it refuses has dropped nothing. Then the project's services go, while
 * their rows still say what to drop: each attachment's instance with its container and data, and
 * any instance of its own nothing attaches; refused, with
 * nothing dropped, while a session holds one (attachments.ts). The transaction refuses again if any
 * attachment or instance row is left, so none is lost to the cascade with its container still
 * running and its port handed out again. Once the row is gone, the toolchains it picked are pushed
 * again without it (its picks went with the row, so an open Settings › Toolchains page would
 * still name it as a user), its toolchain caches go (toolchains/launch.ts removeProjectCaches),
 * and so do its editor's extensions and workspace file (editor/editors.ts
 * removeProjectEditorData, which stops the editor first: a worktree's removal
 * (worktrees/lifecycle.ts) only drops its root from a running editor); a failure there is logged,
 * and the project stays deleted.
 */
export const deleteProject = async (userId: number, id: number): Promise<void> => {
  const found = await findProject(userId, id);
  await assertNoLivePlans(userId, id);
  await clearWorktrees(userId, id, found.githubUrl !== null);
  await withProjectLock(id, async () => {
    let pickedToolchains: Array<string> = [];
    const made = await Worktree.count({
      where: { projectId: id, status: { [Op.in]: [...liveWorktreeStatuses] } },
    });
    if (made > 0) {
      throw new LibraryError(
        'A session made a worktree in this project while it was being deleted, so the project was kept. Delete it again to remove that worktree too.',
        'conflict',
      );
    }
    if (await hasServices(id)) await serviceAttachments().removeProjectAttachments(id);
    await sequelize.transaction(async (transaction) => {
      // Locks the row first, so two deletes of one project run one after the other.
      const project = await Project.findOne({
        where: { id, userId },
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      if (project === null) throw new LibraryError('No such project', 'notFound');
      await assertNoLivePlans(userId, id, transaction);
      await deleteCancelledPlans(userId, id, transaction);
      const left =
        (await ServiceAttachment.count({ where: { projectId: id }, transaction })) +
        (await ServiceInstance.count({ where: { projectId: id }, transaction }));
      if (left > 0) {
        throw new LibraryError(
          'A service of this project was attached or started while it was being deleted, so the project was kept. Delete it again.',
          'conflict',
        );
      }
      // read before the destroy: the picks go with the row (ON DELETE CASCADE)
      pickedToolchains = (
        await ProjectToolchain.findAll({
          where: { projectId: id },
          attributes: ['toolchain'],
          transaction,
        })
      ).map(({ toolchain }) => toolchain);
      await project.destroy({ transaction });
      // A path outside PROJECTS_ROOT is left alone (removeWorkspace refuses it): the row still goes.
      if (project.workspacePath !== null) await removeWorkspace(project.workspacePath);
    });
    await publishToolchains([...new Set(pickedToolchains)]).catch((error: unknown) => {
      console.error(`Publishing the toolchains of deleted project ${id} failed`, error);
    });
    await removeProjectCaches(id).catch((error: unknown) => {
      console.error(`Removing the toolchain caches of deleted project ${id} failed`, error);
    });
    await removeProjectEditorData(id).catch((error: unknown) => {
      console.error(`Removing the editor data of deleted project ${id} failed`, error);
    });
  });
};

// The agents that may use this project, attached by hand or through their seat's org group, so a
// client can warn before a delete detaches it from all of them.
export const findProjectAgents = async (
  userId: number,
  id: number,
): Promise<Array<AgentSummary>> => {
  await findProject(userId, id);
  return findAgentSummaries(userId, await projectAgentIds(userId, id));
};
