import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

const LEADS_OF_SESSIONS_SQL = `
SELECT DISTINCT "parentSessionId" AS "leadId"
FROM "sessions"
WHERE "userId" = $1 AND "retired" = false AND "parentSessionId" = ANY($2::uuid[])`;

export const runningLeadIdsOf = async (
  userId: number,
  runningSessionIds: ReadonlyArray<string>,
): Promise<Array<string>> => {
  if (runningSessionIds.length === 0) return [];
  const rows = await sequelize.query<{ leadId: string }>(LEADS_OF_SESSIONS_SQL, {
    bind: [userId, [...runningSessionIds]],
    type: QueryTypes.SELECT,
  });
  return rows.map((row) => row.leadId);
};
