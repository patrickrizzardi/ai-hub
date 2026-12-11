import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { SessionMode } from '../../../shared/validation/Session';

export interface SessionLabel {
  id: string;
  agentName: string;
  mode: SessionMode;
  title: string | null;
}

export const labelsOf = async (
  userId: number,
  sessionIds: ReadonlyArray<string>,
): Promise<Map<string, SessionLabel>> => {
  if (sessionIds.length === 0) return new Map();
  const rows = await sequelize.query<SessionLabel>(
    `SELECT "s"."id", COALESCE("a"."name", 'an agent') AS "agentName", "s"."mode", "s"."title"
     FROM "sessions" AS "s" LEFT JOIN "agents" AS "a" ON "a"."id" = "s"."agentId"
     WHERE "s"."userId" = :userId AND "s"."id" IN (:sessionIds)`,
    { replacements: { userId, sessionIds }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.id, row]));
};

export const agentNameOf = async (userId: number, agentId: number): Promise<string> => {
  const [row] = await sequelize.query<{ name: string }>(
    `SELECT "name" FROM "agents" WHERE "id" = :agentId AND "userId" = :userId`,
    { replacements: { userId, agentId }, type: QueryTypes.SELECT },
  );
  return row?.name ?? 'an agent';
};
