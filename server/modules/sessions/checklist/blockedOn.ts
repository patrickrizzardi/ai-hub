import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../database/models';

export const blockedOnNames = async (
  userId: number,
  blockedIds: ReadonlyArray<number>,
): Promise<Map<number, string>> => {
  if (blockedIds.length === 0) return new Map();
  const rows = await sequelize.query<{ taskId: number; name: string | null }>(
    `SELECT latest."taskId", "leadAgent"."name"
       FROM (
         SELECT DISTINCT ON (e."taskId") e."taskId", e."userId", e."actorAgentId", e."actorSessionId"
           FROM "taskEvents" AS e
          WHERE e."userId" = :userId AND e."toStatus" = 'blocked' AND e."taskId" IN (:blockedIds)
          ORDER BY e."taskId", e."id" DESC
       ) AS latest
       JOIN "tasks" AS t ON t."id" = latest."taskId" AND t."userId" = latest."userId"
        AND t."assignedAgentId" = latest."actorAgentId"
       JOIN "sessions" AS worker ON worker."id" = latest."actorSessionId" AND worker."userId" = latest."userId"
       JOIN "sessions" AS "leadSession" ON "leadSession"."id" = worker."parentSessionId" AND "leadSession"."userId" = latest."userId"
       JOIN "agents" AS "leadAgent" ON "leadAgent"."id" = "leadSession"."agentId" AND "leadAgent"."userId" = latest."userId"`,
    { replacements: { userId, blockedIds }, type: QueryTypes.SELECT },
  );
  const names = new Map<number, string>();
  for (const { taskId, name } of rows) {
    if (name !== null) names.set(Number(taskId), name);
  }
  return names;
};
