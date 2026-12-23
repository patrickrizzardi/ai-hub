import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

export interface PullOpener {
  prNumber: number;
  openedBySessionId: string;
  ciWokenHeadSha: string | null;
  proofNudgedHeadSha: string | null;
}

export const openersOfPulls = async (
  userId: number,
  projectId: number,
  prNumbers: ReadonlyArray<number>,
): Promise<Map<number, PullOpener>> => {
  const rows = await sequelize.query<PullOpener>(
    `SELECT "prNumber", "sessionId" AS "openedBySessionId", "ciWokenHeadSha", "proofNudgedHeadSha"
       FROM "sessionPulls"
      WHERE "userId" = $1 AND "projectId" = $2 AND "prNumber" = ANY($3::int[])`,
    { bind: [userId, projectId, [...prNumbers]], type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.prNumber, row]));
};

export const markWokenAtHead = async (
  userId: number,
  projectId: number,
  prNumber: number,
  headSha: string,
): Promise<void> => {
  await sequelize.query(
    `UPDATE "sessionPulls" SET "ciWokenHeadSha" = $4
      WHERE "userId" = $1 AND "projectId" = $2 AND "prNumber" = $3`,
    { bind: [userId, projectId, prNumber, headSha], type: QueryTypes.UPDATE },
  );
};

export const markNudgedAtHead = async (
  userId: number,
  projectId: number,
  prNumber: number,
  headSha: string,
): Promise<void> => {
  await sequelize.query(
    `UPDATE "sessionPulls" SET "proofNudgedHeadSha" = $4
      WHERE "userId" = $1 AND "projectId" = $2 AND "prNumber" = $3`,
    { bind: [userId, projectId, prNumber, headSha], type: QueryTypes.UPDATE },
  );
};
