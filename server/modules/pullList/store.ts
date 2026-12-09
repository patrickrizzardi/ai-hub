import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { DoorVerdictKind } from '../../../shared/validation/DoorVerdict';

export interface StoredVerdictSummary {
  headSha: string;
  verdict: DoorVerdictKind;
  computedAt: Date;
}

export const verdictsByPull = async (
  userId: number,
  projectId: number,
  prNumbers: ReadonlyArray<number>,
): Promise<Map<number, Array<StoredVerdictSummary>>> => {
  const rows = await sequelize.query<{ prNumber: number } & StoredVerdictSummary>(
    `SELECT "prNumber", "headSha", "verdict", "computedAt" FROM "prDoorVerdicts"
      WHERE "userId" = $1 AND "projectId" = $2 AND "prNumber" = ANY($3::int[])
      ORDER BY "computedAt" DESC`,
    { bind: [userId, projectId, [...prNumbers]], type: QueryTypes.SELECT },
  );
  const byPull = new Map<number, Array<StoredVerdictSummary>>();
  for (const { prNumber, ...summary } of rows) {
    byPull.set(prNumber, [...(byPull.get(prNumber) ?? []), summary]);
  }
  return byPull;
};

export const finishedDriveCounts = async (
  userId: number,
  projectId: number,
  prNumbers: ReadonlyArray<number>,
): Promise<Map<number, number>> => {
  const rows = await sequelize.query<{ prNumber: number; driveCount: number }>(
    `SELECT "prNumber", count(*)::int AS "driveCount" FROM "browserDrives"
      WHERE "userId" = $1 AND "projectId" = $2 AND "prNumber" = ANY($3::int[])
        AND "status" = 'finished'
      GROUP BY "prNumber"`,
    { bind: [userId, projectId, [...prNumbers]], type: QueryTypes.SELECT },
  );
  return new Map(rows.map(({ prNumber, driveCount }) => [prNumber, driveCount]));
};
