import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

const HAND_OFF_CHAIN_SQL = `"links" ("a", "b") AS (
       SELECT "id", "replacedBySessionId" FROM "sessions"
       WHERE "userId" = :userId AND "replacedBySessionId" IS NOT NULL
       UNION
       SELECT "id", "replacesSessionId" FROM "sessions"
       WHERE "userId" = :userId AND "replacesSessionId" IS NOT NULL
     ), "chain" AS (
       SELECT "id" FROM "sessions" WHERE "id" = :rootId AND "userId" = :userId
       UNION
       SELECT CASE WHEN "links"."a" = "chain"."id" THEN "links"."b" ELSE "links"."a" END
       FROM "links" JOIN "chain" ON "links"."a" = "chain"."id" OR "links"."b" = "chain"."id"
     )`;

export const sessionsInHandOffChain = async (
  userId: number,
  rootId: string,
): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE ${HAND_OFF_CHAIN_SQL} SELECT "id" FROM "chain"`,
    { replacements: { rootId, userId }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
};

export const sessionsInTreeAndHandOffChain = async (
  userId: number,
  rootId: string,
): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE ${HAND_OFF_CHAIN_SQL}, "down" AS (
       SELECT "id" FROM "chain"
       UNION
       SELECT "s"."id" FROM "sessions" AS "s"
       JOIN "down" ON "s"."parentSessionId" = "down"."id" AND "s"."userId" = :userId
     )
     SELECT "id" FROM "down"`,
    { replacements: { rootId, userId }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.id);
};
