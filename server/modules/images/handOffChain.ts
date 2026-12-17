import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

export const handOffChainOf = async (userId: number, sessionId: string): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "chain" AS (
       SELECT "id" FROM "sessions" WHERE "id" = $1 AND "userId" = $2
       UNION
       SELECT "earlier"."id" FROM "sessions" AS "earlier"
       JOIN "chain" ON "earlier"."replacedBySessionId" = "chain"."id"
       WHERE "earlier"."userId" = $2
     )
     SELECT "id" FROM "chain"`,
    { bind: [sessionId, userId], type: QueryTypes.SELECT },
  );
  return rows.map(({ id }) => id);
};
