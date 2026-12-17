import * as v from 'valibot';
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
SELECT "id" FROM "up" UNION SELECT "id" FROM "tree" UNION SELECT "id" FROM "chiefKid"
LIMIT ${SESSIONS_RUNNING_ROWS_MAX + 1}`;

const RUNNING_WINDOW_TOO_LARGE = `The running window holds more than ${SESSIONS_RUNNING_ROWS_MAX} sessions; send a smaller sinceMinutes`;

export const runningWindowIds = async (
  userId: number,
  sinceMinutes: number,
  now: Date = new Date(),
): Promise<Array<string>> => {
  const cutoff = new Date(now.getTime() - sinceMinutes * 60_000);
  const live = [...new Set([...unclosedSessionIds(), ...askingSessionIds()])];
  const rows = await sequelize.query<{ id: string }>(RUNNING_WINDOW_SQL, {
    bind: [userId, live, cutoff],
    type: QueryTypes.SELECT,
  });
  if (rows.length > SESSIONS_RUNNING_ROWS_MAX) {
    throw new v.ValiError([
      {
        kind: 'validation',
        type: 'custom',
        input: sinceMinutes,
        expected: null,
        received: String(sinceMinutes),
        message: RUNNING_WINDOW_TOO_LARGE,
        path: [
          { type: 'object', origin: 'value', input: {}, key: 'sinceMinutes', value: sinceMinutes },
        ],
      },
    ]);
  }
  return rows.map((row) => row.id);
};
