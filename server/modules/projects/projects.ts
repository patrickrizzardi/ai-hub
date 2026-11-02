import { mkdir } from 'node:fs/promises';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import AgentProject from '../../database/models/AgentProject';
import Project from '../../database/models/Project';
import type { AgentSummary } from '../../../shared/validation/Agent';
import { ProjectInputSchema, ProjectUpdateSchema } from '../../../shared/validation/Project';
import { findAgentSummaries } from '../library/agents';
import { LibraryError } from '../library/errors';
import { publishRowUpdated } from '../library/rowUpdated';
import { GitError } from '../git/errors';
import { git } from '../git/git';
import { newWorkspacePath, projectsRoot, removeWorkspace } from './workspace';

/*
 * A user's projects: every way to read and write them, shaped like library/rules.ts (see there
 * for how ownership, validation and errors work). Every function takes the caller's userId and
 * filters on it, so a project that belongs to someone else is a 'notFound', the same as one that
 * does not exist.
 *
 * saveProject with no githubUrl makes the workspace and the row before answering: an empty directory
 * with a local git repository and no remote, and a row that is 'ready'. With a githubUrl it inserts
 * the row at once with status 'cloning' and answers; the clone runs after the response (runClone),
 * and when it ends the row becomes 'ready', or 'failed' with fixed text, and the finished row is
 * pushed to the owner as a "row updated" message (library/rowUpdated.ts), as
 * .claude/rules/transport-and-state.md has it. A project is launched in only once it is 'ready'
 * (launch.ts). A clone that fails removes the directory it made, clears the row's path (or keeps
 * it, when the directory cannot be removed, so a delete retries) and leaves the failed row for the
 * user to see and delete; a server that stops mid-clone leaves a 'cloning' row, which
 * failInterruptedClones turns into 'failed' at the next start, one project at a time, so one
 * that cannot be cleaned up never stops the server starting. Running git, and the server's
 * GITHUB_TOKEN that lets a private repository clone, belong to the git module (git/git.ts); this
 * module decides where the workspace goes and what the row holds. The directory is
 * PROJECTS_ROOT/<uuid> (workspace.ts), so the row carries its path from the first insert.
 * The row is a single INSERT, atomic by itself, so no transaction wraps the clone: one would only
 * hold a database connection open for as long as the clone takes. A local project that fails
 * leaves no directory and no row.
 *
 * Where a project lives is fixed at creation; an update renames it or changes its one-line
 * description (left out of the body, the description stays as stored). A delete removes the row
 * and the workspace directory in one transaction, so a directory that cannot be removed keeps the
 * row and the delete can be retried. Deleting a project also detaches it from every agent (the
 * agentProjects link cascades).
 */

export const findAllProjects = async (userId: number): Promise<Array<Project>> =>
  Project.findAll({ where: { userId }, order: [['name', 'ASC']] });

export const findProject = async (userId: number, id: number): Promise<Project> => {
  const project = await Project.findOne({ where: { id, userId } });
  if (project === null) throw new LibraryError('No such project', 'notFound');
  return project;
};

const failureText = (error: unknown): string =>
  error instanceof GitError ? error.message : 'The clone failed';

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

const runClone = async (project: Project, githubUrl: string): Promise<void> => {
  try {
    await mkdir(projectsRoot(), { recursive: true });
    // git creates the directory itself and refuses one that is not empty
    await git.clone(githubUrl, project.workspacePath ?? '');
  } catch (error) {
    if (!(error instanceof GitError)) console.error(`Cloning project ${project.id} failed`, error);
    await finishClone(project, error);
    return;
  }
  await finishClone(project, undefined);
};

export const saveProject = async (userId: number, input: unknown): Promise<Project> => {
  const { name, description, githubUrl } = v.parse(ProjectInputSchema, input);
  const workspacePath = newWorkspacePath();
  if (githubUrl !== undefined) {
    const project = await Project.create({
      userId,
      name,
      description,
      githubUrl,
      workspacePath,
      status: 'cloning',
    });
    // after the response: nothing awaits it, and runClone reports its own end
    void runClone(project, githubUrl).catch((error: unknown) => {
      console.error(`Finishing the clone of project ${project.id} failed`, error);
    });
    return project;
  }
  try {
    await mkdir(projectsRoot(), { recursive: true });
    // not recursive: it fails rather than reuse a directory that already exists
    await mkdir(workspacePath);
    await git.init(workspacePath);
    return await Project.create({ userId, name, description, githubUrl: null, workspacePath });
  } catch (error) {
    await removeWorkspace(workspacePath);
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

export const deleteProject = async (userId: number, id: number): Promise<void> => {
  await sequelize.transaction(async (transaction) => {
    // Locks the row first, so two deletes of one project run one after the other.
    const project = await Project.findOne({
      where: { id, userId },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (project === null) throw new LibraryError('No such project', 'notFound');
    await project.destroy({ transaction });
    // A path outside PROJECTS_ROOT is left alone (removeWorkspace refuses it): the row still goes.
    if (project.workspacePath !== null) await removeWorkspace(project.workspacePath);
  });
};

// The agents this project is attached to, so a client can warn before a delete detaches it from
// all of them.
export const findProjectAgents = async (
  userId: number,
  id: number,
): Promise<Array<AgentSummary>> => {
  await findProject(userId, id);
  const links = await AgentProject.findAll({ where: { projectId: id, userId } });
  return findAgentSummaries(
    userId,
    links.map((link) => link.agentId),
  );
};
