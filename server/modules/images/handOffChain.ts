import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

export const handOffChainOf = async (userId: number, sessionId: string): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "chain" AS (
       SELECT "id" FROM "sessions" WHERE "id" = :sessionId AND "userId" = :userId
       UNION
       SELECT "earlier"."id" FROM "sessions" AS "earlier"
       JOIN "chain" ON "earlier"."replacedBySessionId" = "chain"."id"
       WHERE "earlier"."userId" = :userId
     )
     SELECT "id" FROM "chain"`,
    { replacements: { sessionId, userId }, type: QueryTypes.SELECT },
  );
  return rows.map(({ id }) => id);
};
