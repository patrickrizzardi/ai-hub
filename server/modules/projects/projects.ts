import { mkdir } from 'node:fs/promises';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import AgentProject from '../../database/models/AgentProject';
import Project from '../../database/models/Project';
import type { AgentSummary } from '../../../shared/validation/Agent';
import { ProjectInputSchema, ProjectUpdateSchema } from '../../../shared/validation/Project';
import { findAgentSummaries } from '../library/agents';
import { LibraryError } from '../library/errors';
import { git } from '../git/git';
import { newWorkspacePath, projectsRoot, removeWorkspace } from './workspace';

/*
 * A user's projects: every way to read and write them, shaped like library/rules.ts (see there
 * for how ownership, validation and errors work). Every function takes the caller's userId and
 * filters on it, so a project that belongs to someone else is a 'notFound', the same as one that
 * does not exist.
 *
 * saveProject makes the workspace and then the row. With no githubUrl the workspace is an empty
 * directory with a local git repository and no remote; with one it is a clone. Running git, and
 * the server's GITHUB_TOKEN that lets a private repository clone, belong to the git module
 * (git/git.ts); this module decides where the workspace goes and what the row holds. The
 * directory is PROJECTS_ROOT/<uuid> (workspace.ts), so the row is inserted once, already
 * carrying its path.
 * The row is a single INSERT, atomic by itself, so no transaction wraps the clone: one would only
 * hold a database connection open for as long as the clone takes. If anything fails, the directory
 * this call created is removed and no row exists; a failure is never left half-made.
 *
 * Where a project lives is fixed at creation; an update only renames it. A delete removes the row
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

export const saveProject = async (userId: number, input: unknown): Promise<Project> => {
  const { name, githubUrl } = v.parse(ProjectInputSchema, input);
  const workspacePath = newWorkspacePath();
  try {
    await mkdir(projectsRoot(), { recursive: true });
    if (githubUrl === undefined) {
      // not recursive: it fails rather than reuse a directory that already exists
      await mkdir(workspacePath);
      await git.init(workspacePath);
    } else {
      // git creates the directory itself and refuses one that is not empty
      await git.clone(githubUrl, workspacePath);
    }
    return await Project.create({
      userId,
      name,
      githubUrl: githubUrl ?? null,
      workspacePath,
    });
  } catch (error) {
    await removeWorkspace(workspacePath);
    throw error;
  }
};

export const updateProject = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<Project> => {
  const fields = v.parse(ProjectUpdateSchema, input);
  const [count, [updated]] = await Project.update(fields, {
    where: { id, userId },
    returning: true,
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
