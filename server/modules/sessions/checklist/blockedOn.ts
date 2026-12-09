import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../database/models';

export const blockedOnNames = async (
  userId: number,
  blockedIds: ReadonlyArray<number>,
): Promise<Map<number, string>> => {
  if (blockedIds.length === 0) return new Map();
  const rows = await sequelize.query<{ taskId: number; name: string | null }>(
    `SELECT DISTINCT ON (e."taskId") e."taskId", "leadAgent"."name"
       FROM "taskEvents" AS e
       LEFT JOIN "sessions" AS worker ON worker."id" = e."actorSessionId" AND worker."userId" = e."userId"
       LEFT JOIN "sessions" AS "leadSession" ON "leadSession"."id" = worker."parentSessionId" AND "leadSession"."userId" = e."userId"
       LEFT JOIN "agents" AS "leadAgent" ON "leadAgent"."id" = "leadSession"."agentId" AND "leadAgent"."userId" = e."userId"
      WHERE e."userId" = :userId AND e."toStatus" = 'blocked' AND e."taskId" IN (:blockedIds)
      ORDER BY e."taskId", e."at" DESC, e."id" DESC`,
    { replacements: { userId, blockedIds }, type: QueryTypes.SELECT },
  );
  const names = new Map<number, string>();
  for (const { taskId, name } of rows) {
    if (name !== null) names.set(Number(taskId), name);
  }
  return names;
};
