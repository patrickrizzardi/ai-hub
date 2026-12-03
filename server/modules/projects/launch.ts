import { stat } from 'node:fs/promises';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Project from '../../database/models/Project';
import { LibraryError } from '../library/errors';
import { sharedGitDir } from '../worktrees/shared';
import { AGENT_PROJECT_ACCESS, agentMayUseProject } from './agentAccess';
import { isWorkspacePath } from './workspace';

/*
 * Which directory an agent's launch runs in. A launch is in exactly one project: the caller names
 * one project id and gets one working directory, and the only way to work in two projects with the
 * same agent is two launches, each with its own cwd. There is deliberately no list-taking
 * variant of this function.
 *
 * An agent may be launched in a project only if the project is attached to it, by hand or through
 * its seat's org group (agentAccess.ts, the one definition). The link rows carry the user id, and
 * the composite foreign keys (migrations 14 and 149) make the database refuse a link whose agent,
 * group or project belongs to a different user, so access owned by this caller means the agent and
 * the project are both the caller's. A project that is not attached, not the caller's, missing, without a
 * finished workspace (a clone still running or failed), or whose directory is gone all answer the same 'notFound' with the same message, so a
 * probe learns nothing about which ids exist. A workspace path outside PROJECTS_ROOT is refused
 * the same way: the cwd of an agent must never be the hub's own tree.
 *
 * The session dispatch (modules/sessions/dispatch.ts) calls it for a new session and again on
 * every resume. It returns what RunOptions.cwd in claude/execute.ts takes: the project's shared
 * folder, which every launch there mounts read-only (sessions/runOptions.ts, claude/confine.ts),
 * and, once that folder is the hub's checkout (worktrees/shared.ts), the hub repository it is
 * checked out of as gitDir, mounted read-only beside it so git works inside.
 *
 * launchableProjects lists, for the hub's list_agents tool, the projects of several agents that
 * resolveLaunchProject would accept (attached, ready, a workspace folder present), and those
 * attached but not, by the same test (launchCwd), so the list cannot promise a project a dispatch
 * then refuses.
 */

const refused = (): LibraryError => new LibraryError('No such project for this agent', 'notFound');

const isDirectory = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
};

// The folder a launch in this project runs in, or null while it has none to launch in: a clone
// still running or failed, a path outside PROJECTS_ROOT, or a directory that is gone.
export const launchCwd = async (project: {
  status: string;
  workspacePath: string | null;
}): Promise<string | null> => {
  const cwd = project.status === 'ready' ? project.workspacePath : null;
  return cwd !== null && isWorkspacePath(cwd) && (await isDirectory(cwd)) ? cwd : null;
};

export const resolveLaunchProject = async (
  userId: number,
  agentId: number,
  projectId: number,
): Promise<{ cwd: string; gitDir?: string }> => {
  // One project means one id. At runtime a caller can hand over whatever it parsed (a JSON array
  // would otherwise reach the query as an IN list), so anything but a whole number is refused.
  if (!Number.isSafeInteger(projectId)) throw refused();
  if (!(await agentMayUseProject(userId, agentId, projectId))) throw refused();
  const project = await Project.findOne({ where: { id: projectId, userId } });
  const cwd = project === null ? null : await launchCwd(project);
  if (project === null || cwd === null) throw refused();
  const gitDir = await sharedGitDir(project);
  return gitDir === null ? { cwd } : { cwd, gitDir };
};

export interface AttachedProject {
  projectId: number;
  name: string;
}

// An agent's attached projects: those a launch accepts, and those it would refuse.
export interface AgentProjects {
  ready: Array<AttachedProject>;
  notReady: Array<AttachedProject>;
}

interface AttachedRow {
  agentId: number;
  projectId: number;
  name: string;
  status: string;
  workspacePath: string | null;
}

// The attached projects of each of the user's agents in one query, by name then id; an agent with
// none gets empty lists.
export const launchableProjects = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, AgentProjects>> => {
  const byAgent = new Map<number, AgentProjects>(
    agentIds.map((id) => [id, { ready: [], notReady: [] }]),
  );
  if (agentIds.length === 0) return byAgent;
  const rows = await sequelize.query<AttachedRow>(
    `SELECT "ap"."agentId", "p"."id" AS "projectId", "p"."name", "p"."status", "p"."workspacePath"
     FROM (${AGENT_PROJECT_ACCESS}) AS "ap"
     JOIN "projects" AS "p" ON "p"."id" = "ap"."projectId" AND "p"."userId" = "ap"."userId"
     WHERE "ap"."userId" = :userId AND "ap"."agentId" IN (:agentIds)
     ORDER BY "p"."name", "p"."id"`,
    { replacements: { userId, agentIds }, type: QueryTypes.SELECT },
  );
  const launchable = await Promise.all(rows.map(async (row) => (await launchCwd(row)) !== null));
  rows.forEach(({ agentId, projectId, name }, index) => {
    byAgent.get(agentId)?.[launchable[index] === true ? 'ready' : 'notReady'].push({
      projectId,
      name,
    });
  });
  return byAgent;
};
