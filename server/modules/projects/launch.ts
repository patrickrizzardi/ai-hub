import { stat } from 'node:fs/promises';
import AgentProject from '../../database/models/AgentProject';
import Project from '../../database/models/Project';
import { LibraryError } from '../library/errors';
import { isWorkspacePath } from './workspace';

/*
 * Which directory an agent's launch runs in. A launch is in exactly one project: the caller names
 * one project id and gets one working directory, and the only way to work in two projects with the
 * same agent is two launches, each with its own cwd. There is deliberately no list-taking
 * variant of this function.
 *
 * An agent may be launched in a project only if the project is attached to it (the agentProjects
 * link, written through the agent's projectIds). The link row carries the user id, and the
 * composite foreign keys (migration 14) make the database refuse a link whose agent or project
 * belongs to a different user, so a link owned by this caller means the agent and the project are
 * both the caller's. A project that is not attached, not the caller's, missing, without a
 * finished workspace (a clone still running or failed), or whose directory is gone all answer the same 'notFound' with the same message, so a
 * probe learns nothing about which ids exist. A workspace path outside PROJECTS_ROOT is refused
 * the same way: the cwd of an agent must never be the hub's own tree.
 *
 * The session dispatch (modules/sessions/dispatch.ts) calls it for a new session and again on
 * every resume. It returns what RunOptions.cwd in claude/execute.ts takes.
 */

const refused = (): LibraryError => new LibraryError('No such project for this agent', 'notFound');

const isDirectory = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
};

export const resolveLaunchProject = async (
  userId: number,
  agentId: number,
  projectId: number,
): Promise<{ cwd: string }> => {
  // One project means one id. At runtime a caller can hand over whatever it parsed (a JSON array
  // would otherwise reach the query as an IN list), so anything but a whole number is refused.
  if (!Number.isSafeInteger(projectId)) throw refused();
  const link = await AgentProject.findOne({ where: { agentId, projectId, userId } });
  if (link === null) throw refused();
  const project = await Project.findOne({ where: { id: projectId, userId } });
  // a clone still running (or failed) has no finished workspace to launch in
  const cwd = project?.status === 'ready' ? project.workspacePath : null;
  if (cwd === null || !isWorkspacePath(cwd) || !(await isDirectory(cwd))) throw refused();
  return { cwd };
};
