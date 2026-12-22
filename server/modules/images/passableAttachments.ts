import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { handOffChainOf } from './handOffChain';

interface PassableAttachment {
  id: string;
  name: string;
  kind: string;
}

export const passableAttachmentsOf = async (
  userId: number,
  sessionId: string,
): Promise<Array<PassableAttachment>> => {
  const chain = await handOffChainOf(userId, sessionId);
  return sequelize.query<PassableAttachment>(
    `SELECT "id", "name", 'image' AS "kind", "createdAt" FROM "sessionImages"
     WHERE "sessionId" = ANY($1::uuid[]) AND "userId" = $2
       AND ("messageId" IS NOT NULL OR "source" = 'agent')
     UNION ALL
     SELECT "id", "name", "kind"::text, "createdAt" FROM "sessionFiles"
     WHERE "sessionId" = ANY($1::uuid[]) AND "userId" = $2
       AND "kind" NOT IN ('video', 'archive')
       AND ("messageId" IS NOT NULL OR "source" = 'agent')
     ORDER BY "createdAt", "id"`,
    { bind: [chain, userId], type: QueryTypes.SELECT },
  );
};
