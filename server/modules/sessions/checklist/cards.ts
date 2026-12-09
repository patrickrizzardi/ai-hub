import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../database/models';

export const cardIdsHandedDown = async (
  userId: number,
  sessionId: string,
): Promise<Array<number>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "links" AS (
       SELECT "id" AS "from", "replacedBySessionId" AS "to" FROM "sessions"
       WHERE "userId" = :userId AND "replacedBySessionId" IS NOT NULL
       UNION ALL
       SELECT "id", "replacesSessionId" FROM "sessions"
       WHERE "userId" = :userId AND "replacesSessionId" IS NOT NULL
     ), "chain" AS (
       SELECT "id" FROM "sessions" WHERE "id" = :sessionId AND "userId" = :userId
       UNION
       SELECT CASE WHEN "links"."from" = "chain"."id" THEN "links"."to" ELSE "links"."from" END
       FROM "links" JOIN "chain" ON "links"."from" = "chain"."id" OR "links"."to" = "chain"."id"
     ), "children" AS (
       SELECT "id", "sentForTaskId" FROM "sessions"
       WHERE "userId" = :userId AND "parentSessionId" IN (SELECT "id" FROM "chain")
     )
     SELECT "firstEvent"."taskId" AS "id" FROM "taskEvents" AS "firstEvent"
     WHERE "firstEvent"."userId" = :userId
       AND "firstEvent"."actorSessionId" IN (SELECT "id" FROM "chain")
       AND "firstEvent"."id" = (
         SELECT min("history"."id") FROM "taskEvents" AS "history" WHERE "history"."taskId" = "firstEvent"."taskId"
       )
     UNION
     SELECT "sentForTaskId" FROM "children" WHERE "sentForTaskId" IS NOT NULL
     UNION
     SELECT "id" FROM "tasks"
     WHERE "userId" = :userId AND "acceptedSessionId" IN (SELECT "id" FROM "children")`,
    { replacements: { sessionId, userId }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => Number(row.id)).sort((a, b) => a - b);
};
