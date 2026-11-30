import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { RESOURCE_SAMPLE_INTERVAL_MS } from '../../../shared/validation/ResourceUsage';
import type {
  ProjectLive,
  ResourceUsageLive,
  ServiceLive,
  SessionLive,
} from '../../../shared/validation/ResourceUsage';
import type { Sample } from './sampleCycle';

/*
 * The latest reading as one user's live answer (shared/validation/ResourceUsage.ts): only that
 * user's sessions and services, grouped by project, the machine as the whole host. O(s + c + g log g)
 * for s sessions, c services and g projects, with one query for the project names.
 */

const projectNames = async (
  userId: number,
  projectIds: Array<number>,
): Promise<Map<number, string>> => {
  if (projectIds.length === 0) return new Map();
  const rows = await sequelize.query<{ id: number; name: string }>(
    `SELECT "id", "name" FROM "projects" WHERE "userId" = :userId AND "id" IN (:projectIds)`,
    { replacements: { userId, projectIds }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map(({ id, name }) => [Number(id), name]));
};

const byMemory = (a: { memoryBytes: number }, b: { memoryBytes: number }): number =>
  b.memoryBytes - a.memoryBytes;

export const liveUsageFor = async (
  userId: number,
  sample: Sample | null,
): Promise<ResourceUsageLive> => {
  const projects = new Map<number | null, ProjectLive>();
  const projectOf = (projectId: number | null): ProjectLive => {
    const found = projects.get(projectId);
    if (found !== undefined) return found;
    const made: ProjectLive = {
      projectId,
      projectName: null,
      cpuCores: 0,
      memoryBytes: 0,
      pids: 0,
      sessions: [],
      services: [],
    };
    projects.set(projectId, made);
    return made;
  };

  for (const reading of sample?.sessions ?? []) {
    if (reading.userId !== userId) continue;
    const session: SessionLive = {
      sessionId: reading.sessionId,
      title: reading.title,
      agent:
        reading.agentId === null || reading.agentName === null
          ? null
          : { id: reading.agentId, name: reading.agentName },
      processes: reading.processes,
      cpuCores: reading.cpuCores,
      memoryBytes: reading.memoryBytes,
      heaviest: reading.heaviest,
    };
    const project = projectOf(reading.projectId);
    project.sessions.push(session);
    project.cpuCores += session.cpuCores;
    project.memoryBytes += session.memoryBytes;
    project.pids += session.processes;
  }
  for (const reading of sample?.services ?? []) {
    if (reading.userId !== userId) continue;
    const service: ServiceLive = {
      instanceId: reading.instanceId,
      service: reading.service,
      version: reading.version,
      cpuCores: reading.cpuCores,
      memoryBytes: reading.memoryBytes,
      memoryLimitBytes: reading.memoryLimitBytes,
      pids: reading.pids,
    };
    const project = projectOf(reading.projectId);
    project.services.push(service);
    project.cpuCores += service.cpuCores;
    project.memoryBytes += service.memoryBytes;
    project.pids += service.pids;
  }

  const names = await projectNames(
    userId,
    [...projects.keys()].filter((projectId): projectId is number => projectId !== null),
  );
  const list = [...projects.values()];
  for (const project of list) {
    project.projectName =
      project.projectId === null ? null : (names.get(project.projectId) ?? null);
    project.sessions.sort(byMemory);
    project.services.sort(byMemory);
  }
  list.sort(byMemory);

  return {
    sampledAt: sample === null ? null : new Date(sample.at).toISOString(),
    intervalMs: RESOURCE_SAMPLE_INTERVAL_MS,
    machine: sample?.machine ?? null,
    hub: {
      cpuCores: list.reduce((sum, project) => sum + project.cpuCores, 0),
      memoryBytes: list.reduce((sum, project) => sum + project.memoryBytes, 0),
      pids: list.reduce((sum, project) => sum + project.pids, 0),
      sessions: list.reduce((sum, project) => sum + project.sessions.length, 0),
      services: list.reduce((sum, project) => sum + project.services.length, 0),
    },
    projects: list,
    problems: sample?.problems ?? [],
  };
};
