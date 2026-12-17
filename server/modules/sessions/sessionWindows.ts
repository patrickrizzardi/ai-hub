import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { SESSIONS_RUNNING_ROWS_MAX } from '../../../shared/validation/Session';
import { askingSessionIds } from './questions';
import { unclosedSessionIds } from './runLog';

const ANCESTORS_SQL = `
WITH RECURSIVE "up" ("id", "parentSessionId") AS (
  SELECT "id", "parentSessionId" FROM "sessions" WHERE "userId" = $1 AND "id" = ANY($2::uuid[])
  UNION
  SELECT "p"."id", "p"."parentSessionId" FROM "sessions" AS "p"
  JOIN "up" ON "p"."id" = "up"."parentSessionId" AND "p"."userId" = $1
)
SELECT "id" FROM "up"`;

export const idsWithAncestors = async (
  userId: number,
  ids: ReadonlyArray<string>,
): Promise<Array<string>> => {
  if (ids.length === 0) return [];
  const rows = await sequelize.query<{ id: string }>(ANCESTORS_SQL, {
    bind: [userId, [...ids]],
    type: QueryTypes.SELECT,
  });
  return rows.map((row) => row.id);
};

const RUNNING_WINDOW_SQL = `
WITH RECURSIVE "seed" ("id") AS (
  SELECT "id" FROM "sessions" WHERE "userId" = $1 AND "id" = ANY($2::uuid[])
  UNION
  SELECT "r"."sessionId" FROM "runs" AS "r" JOIN "sessions" AS "s" ON "s"."id" = "r"."sessionId"
  WHERE "s"."userId" = $1
    AND ("r"."endedAt" >= $3 OR ("r"."endedAt" IS NULL AND "r"."startedAt" >= $3))
), "up" ("id", "parentSessionId", "projectId", "noProject") AS (
  SELECT "s"."id", "s"."parentSessionId", "s"."projectId", "s"."noProject"
  FROM "sessions" AS "s" JOIN "seed" ON "seed"."id" = "s"."id"
  UNION
  SELECT "p"."id", "p"."parentSessionId", "p"."projectId", "p"."noProject"
  FROM "sessions" AS "p" JOIN "up" ON "p"."id" = "up"."parentSessionId" AND "p"."userId" = $1
), "leads" ("id", "projectId") AS (
  SELECT "up"."id", "up"."projectId" FROM "up"
  LEFT JOIN "sessions" AS "dispatcher"
    ON "dispatcher"."id" = "up"."parentSessionId" AND "dispatcher"."userId" = $1
  WHERE "up"."projectId" IS NOT NULL
    AND ("dispatcher"."id" IS NULL OR "dispatcher"."projectId" IS DISTINCT FROM "up"."projectId")
), "tree" ("id", "projectId") AS (
  SELECT "id", "projectId" FROM "leads"
  UNION
  SELECT "child"."id", "child"."projectId" FROM "sessions" AS "child"
  JOIN "tree" ON "child"."parentSessionId" = "tree"."id" AND "child"."userId" = $1
  WHERE ("child"."projectId" IS NULL AND "child"."noProject")
    OR ("child"."projectId" IS NOT NULL AND "child"."projectId" = "tree"."projectId")
), "chiefKid" ("id") AS (
  SELECT DISTINCT ON ("child"."parentSessionId") "child"."id"
  FROM "sessions" AS "child" JOIN "up" ON "child"."parentSessionId" = "up"."id"
  WHERE "up"."noProject" AND "child"."noProject" AND "child"."userId" = $1
  ORDER BY "child"."parentSessionId", "child"."createdAt" DESC, "child"."id"
)
SELECT "members"."id" FROM (
  SELECT "id", min("rank") AS "rank" FROM (
    SELECT "id", 0 AS "rank" FROM "up"
    UNION ALL SELECT "id", 1 FROM "tree"
    UNION ALL SELECT "id", 1 FROM "chiefKid"
  ) AS "every" GROUP BY "id"
) AS "members" JOIN "sessions" AS "s" ON "s"."id" = "members"."id"
ORDER BY "members"."rank", "s"."updatedAt" DESC, "members"."id"
LIMIT ${SESSIONS_RUNNING_ROWS_MAX + 1}`;

export const runningWindowIds = async (
  userId: number,
  sinceMinutes: number,
  now: Date = new Date(),
): Promise<{ ids: Array<string>; truncated: boolean }> => {
  const cutoff = new Date(now.getTime() - sinceMinutes * 60_000);
  const live = [...new Set([...unclosedSessionIds(), ...askingSessionIds()])];
  const rows = await sequelize.query<{ id: string }>(RUNNING_WINDOW_SQL, {
    bind: [userId, live, cutoff],
    type: QueryTypes.SELECT,
  });
  const truncated = rows.length > SESSIONS_RUNNING_ROWS_MAX;
  if (truncated) {
    console.warn(
      `The running window of user ${userId} holds more than ${SESSIONS_RUNNING_ROWS_MAX} sessions (sinceMinutes ${sinceMinutes}); answering the ${SESSIONS_RUNNING_ROWS_MAX} that matter most: the running sessions and their ancestors first, then the newest of the trees`,
    );
  }
  return { ids: rows.slice(0, SESSIONS_RUNNING_ROWS_MAX).map((row) => row.id), truncated };
};

const PROJECT_LEADS_SQL = `
WITH RECURSIVE "up" ("origin", "id", "parentSessionId", "projectId") AS (
  SELECT "s"."id", "p"."id", "p"."parentSessionId", "p"."projectId"
  FROM "sessions" AS "s" JOIN "sessions" AS "p" ON "p"."id" = "s"."parentSessionId" AND "p"."userId" = $1
  WHERE "s"."userId" = $1 AND "s"."projectId" = $2
  UNION
  SELECT "up"."origin", "p"."id", "p"."parentSessionId", "p"."projectId"
  FROM "up" JOIN "sessions" AS "p" ON "p"."id" = "up"."parentSessionId" AND "p"."userId" = $1
)
SELECT "s"."id" FROM "sessions" AS "s"
WHERE "s"."userId" = $1 AND "s"."projectId" = $2
  AND "s"."id" NOT IN (SELECT "sessionId" FROM "taskVerifications")
  AND NOT EXISTS (SELECT 1 FROM "up" WHERE "up"."origin" = "s"."id" AND "up"."projectId" = $2)`;

export const projectLeadIds = async (userId: number, projectId: number): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(PROJECT_LEADS_SQL, {
    bind: [userId, projectId],
    type: QueryTypes.SELECT,
  });
  return rows.map((row) => row.id);
};
