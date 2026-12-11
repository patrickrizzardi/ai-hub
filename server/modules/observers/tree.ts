import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { SessionMode } from '../../../shared/validation/Session';

const NEXT_UP = `COALESCE(
  "s"."parentSessionId",
  (SELECT "p"."id" FROM "sessions" AS "p" WHERE "p"."replacedBySessionId" = "s"."id" AND "p"."userId" = "s"."userId" LIMIT 1),
  "s"."replacesSessionId"
)`;

export const treeRootOf = async (userId: number, sessionId: string): Promise<string | null> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "up"("id", "next") AS (
       SELECT "s"."id", ${NEXT_UP} FROM "sessions" AS "s"
       WHERE "s"."id" = :sessionId AND "s"."userId" = :userId
       UNION
       SELECT "s"."id", ${NEXT_UP} FROM "sessions" AS "s"
       JOIN "up" ON "s"."id" = "up"."next"
       WHERE "s"."userId" = :userId
     )
     SELECT "id" FROM "up" WHERE "next" IS NULL`,
    { replacements: { userId, sessionId }, type: QueryTypes.SELECT },
  );
  return rows[0]?.id ?? null;
};

export interface TreeSession {
  id: string;
  agentId: number | null;
  mode: SessionMode;
}

export const treeSessionsOf = async (userId: number, rootId: string): Promise<Array<TreeSession>> =>
  sequelize.query<TreeSession>(
    `WITH RECURSIVE "down"("id") AS (
       SELECT "id" FROM "sessions" WHERE "id" = :rootId AND "userId" = :userId
       UNION
       SELECT "s"."id" FROM "down"
       JOIN "sessions" AS "above" ON "above"."id" = "down"."id"
       JOIN "sessions" AS "s" ON "s"."userId" = :userId
         AND ("s"."parentSessionId" = "above"."id"
           OR "s"."replacesSessionId" = "above"."id"
           OR "s"."id" = "above"."replacedBySessionId")
     )
     SELECT "s"."id", "s"."agentId", "s"."mode" FROM "down" JOIN "sessions" AS "s" ON "s"."id" = "down"."id"`,
    { replacements: { userId, rootId }, type: QueryTypes.SELECT },
  );
