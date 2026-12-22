import { QueryTypes } from 'sequelize';
import type { PauseAllState } from '../../../shared/validation/PauseAll';
import { sequelize } from '../../database/models';

const ANCESTRY_DEPTH_LIMIT = 100;

const PROJECT_OF_SESSIONS_SQL = `
WITH RECURSIVE "chain" ("origin", "projectId", "above", "depth") AS (
  SELECT "s"."id", "s"."projectId",
         COALESCE("s"."parentSessionId", "o"."rootSessionId"), 0
  FROM "sessions" AS "s"
  LEFT JOIN "observerSessions" AS "o" ON "o"."sessionId" = "s"."id"
  WHERE "s"."userId" = $1 AND "s"."id" = ANY($2::uuid[])
  UNION ALL
  SELECT "chain"."origin", "p"."projectId",
         COALESCE("p"."parentSessionId", "o"."rootSessionId"), "chain"."depth" + 1
  FROM "chain"
  JOIN "sessions" AS "p" ON "p"."id" = "chain"."above" AND "p"."userId" = $1
  LEFT JOIN "observerSessions" AS "o" ON "o"."sessionId" = "p"."id"
  WHERE "chain"."projectId" IS NULL AND "chain"."depth" < ${ANCESTRY_DEPTH_LIMIT}
)
SELECT "origin", "projectId" FROM "chain" WHERE "projectId" IS NOT NULL`;

export const runningByProjectOf = async (
  userId: number,
  runningSessionIds: ReadonlyArray<string>,
): Promise<PauseAllState['runningByProject']> => {
  if (runningSessionIds.length === 0) return [];
  const rows = await sequelize.query<{ origin: string; projectId: string }>(
    PROJECT_OF_SESSIONS_SQL,
    { bind: [userId, [...runningSessionIds]], type: QueryTypes.SELECT },
  );
  const counts = new Map<number, number>();
  for (const projectId of new Map(
    rows.map((row) => [row.origin, Number(row.projectId)]),
  ).values()) {
    counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
  }
  return [...counts].map(([projectId, running]) => ({ projectId, running }));
};
