import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { containerName } from '../services/containers';
import ServiceInstance from '../../database/models/ServiceInstance';
import type { InstanceMeta, SessionMeta } from './sampleCycle';

/*
 * Who a reading belongs to: a session's owner, project, agent and title, and a service container's
 * instance and project owner, read from the database each cycle (two small queries; a session's
 * title can change and a project's owner never does, so nothing is cached). The sampler's cycle
 * (sampleCycle.ts) takes these as functions, so a test gives it its own.
 */

interface SessionLookupRow {
  id: string;
  userId: number | null;
  projectId: number | null;
  agentId: number | null;
  agentName: string | null;
  title: string | null;
}

// O(k) for k live sessions, by the sessions' primary key.
export const loadSessionMeta = async (
  sessionIds: Array<string>,
): Promise<Map<string, SessionMeta>> => {
  if (sessionIds.length === 0) return new Map();
  const rows = await sequelize.query<SessionLookupRow>(
    `SELECT s."id", s."userId", s."projectId", s."agentId", a."name" AS "agentName", s."title"
       FROM "sessions" s LEFT JOIN "agents" a ON a."id" = s."agentId"
      WHERE s."id" IN (:ids)`,
    { replacements: { ids: sessionIds }, type: QueryTypes.SELECT },
  );
  return new Map(
    rows.map(({ id, ...meta }) => [
      id,
      {
        userId: meta.userId === null ? null : Number(meta.userId),
        projectId: meta.projectId === null ? null : Number(meta.projectId),
        agentId: meta.agentId === null ? null : Number(meta.agentId),
        agentName: meta.agentName,
        title: meta.title,
      },
    ]),
  );
};

// The instances whose container may be running: one per project, service and version, each with its
// project's owner. O(i) for i instances, two queries.
export const loadRunningInstances = async (): Promise<Array<InstanceMeta>> => {
  const instances = await ServiceInstance.findAll({
    where: { state: ['running', 'starting', 'stopping'] },
  });
  const projectIds = [...new Set(instances.flatMap(({ projectId }) => projectId ?? []))];
  if (projectIds.length === 0) return [];
  const owners = await sequelize.query<{ id: number; userId: number }>(
    `SELECT "id", "userId" FROM "projects" WHERE "id" IN (:projectIds)`,
    { replacements: { projectIds }, type: QueryTypes.SELECT },
  );
  const ownerOf = new Map(owners.map(({ id, userId }) => [Number(id), Number(userId)]));
  return instances.flatMap((instance) => {
    // an instance of no project (one migration 96 retired) is no one's
    const projectId = instance.projectId === null ? null : Number(instance.projectId);
    const userId = projectId === null ? undefined : ownerOf.get(projectId);
    if (projectId === null || userId === undefined) return [];
    return [
      {
        instanceId: Number(instance.id),
        service: instance.service,
        version: instance.version,
        containerName: containerName(instance),
        projectId,
        userId,
      },
    ];
  });
};
