import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

export interface RecordedPull {
  projectId: number;
  prNumber: number;
  openedBySessionId: string;
  openedByAgent: string | null;
}

export const recordSessionPull = async (input: {
  userId: number;
  projectId: number;
  prNumber: number;
  sessionId: string | null | undefined;
}): Promise<void> => {
  if (input.sessionId === null || input.sessionId === undefined) return;
  await sequelize.query(
    `INSERT INTO "sessionPulls" ("userId", "projectId", "prNumber", "sessionId")
     SELECT $1, $2, $3, "id" FROM "sessions" WHERE "id" = $4 AND "userId" = $1
     ON CONFLICT ("userId", "projectId", "prNumber") DO NOTHING`,
    {
      bind: [input.userId, input.projectId, input.prNumber, input.sessionId],
      type: QueryTypes.INSERT,
    },
  );
};

export const pullsOpenedBy = async (
  userId: number,
  sessionIds: ReadonlyArray<string>,
): Promise<Array<RecordedPull>> =>
  sequelize.query<RecordedPull>(
    `SELECT "sp"."projectId"::int AS "projectId", "sp"."prNumber",
            "sp"."sessionId" AS "openedBySessionId", "a"."name" AS "openedByAgent"
       FROM "sessionPulls" AS "sp"
       JOIN "sessions" AS "s" ON "s"."id" = "sp"."sessionId" AND "s"."userId" = "sp"."userId"
       LEFT JOIN "agents" AS "a" ON "a"."id" = "s"."agentId" AND "a"."userId" = "s"."userId"
      WHERE "sp"."userId" = $1 AND "sp"."sessionId" = ANY($2::uuid[])`,
    { bind: [userId, [...sessionIds]], type: QueryTypes.SELECT },
  );

export const sessionsOfPulls = async (
  userId: number,
  projectId: number,
  prNumbers: ReadonlyArray<number>,
): Promise<Map<number, string>> => {
  const rows = await sequelize.query<{ prNumber: number; sessionId: string }>(
    `SELECT "prNumber", "sessionId" FROM "sessionPulls"
      WHERE "userId" = $1 AND "projectId" = $2 AND "prNumber" = ANY($3::int[])`,
    { bind: [userId, projectId, [...prNumbers]], type: QueryTypes.SELECT },
  );
  return new Map(rows.map(({ prNumber, sessionId }) => [prNumber, sessionId]));
};
