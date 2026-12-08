import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

/*
 * The drive log: one "browserDrives" row per drive (migration 155), written only here and only by
 * the hub. routes are appended as the browser navigates, in order, never given by the agent.
 */

export interface DriveRoute {
  route: string;
  at: string;
}

export interface DriveRow {
  id: string;
  userId: number;
  sessionId: string | null;
  projectId: number | null;
  prNumber: number | null;
  prHeadSha: string | null;
  status: 'open' | 'finished' | 'abandoned' | 'failed';
  endReason: string | null;
  routes: Array<DriveRoute>;
  artifactId: string | null;
  startedAt: Date;
  endedAt: Date | null;
}

export interface DriveStart {
  userId: number;
  sessionId: string | null;
  projectId: number | null;
  prNumber: number | null;
  prHeadSha: string | null;
}

export const insertOpenDrive = async (start: DriveStart): Promise<string> => {
  const rows = await sequelize.query<{ id: string }>(
    `INSERT INTO "browserDrives" ("userId", "sessionId", "projectId", "prNumber", "prHeadSha")
     VALUES ($1, $2, $3, $4, $5) RETURNING "id"`,
    {
      bind: [start.userId, start.sessionId, start.projectId, start.prNumber, start.prHeadSha],
      type: QueryTypes.SELECT,
    },
  );
  const [row] = rows;
  if (row === undefined) throw new Error('The drive log did not return the new drive');
  return row.id;
};

export const setDrivePullRequest = async (
  driveId: string,
  pullRequest: { prNumber: number | null; prHeadSha: string | null },
): Promise<void> => {
  await sequelize.query(
    `UPDATE "browserDrives" SET "prNumber" = $2, "prHeadSha" = $3 WHERE "id" = $1`,
    { bind: [driveId, pullRequest.prNumber, pullRequest.prHeadSha] },
  );
};

export const appendRoute = async (driveId: string, route: DriveRoute): Promise<void> => {
  await sequelize.query(
    `UPDATE "browserDrives" SET "routes" = "routes" || $2::jsonb WHERE "id" = $1`,
    { bind: [driveId, JSON.stringify([route])] },
  );
};

export const finishDrive = async (
  driveId: string,
  outcome: {
    status: 'finished' | 'failed';
    endReason: string;
    artifactId: string | null;
  },
): Promise<void> => {
  await sequelize.query(
    `UPDATE "browserDrives"
        SET "status" = $2, "endReason" = $3, "artifactId" = $4, "endedAt" = now()
      WHERE "id" = $1 AND "status" = 'open'`,
    { bind: [driveId, outcome.status, outcome.endReason, outcome.artifactId] },
  );
};

// At boot: a drive still open belongs to a hub process that is gone, with its browser.
export const abandonOpenDrives = async (): Promise<number> => {
  const [, meta] = (await sequelize.query(
    `UPDATE "browserDrives"
        SET "status" = 'abandoned', "endReason" = 'hubRestarted', "endedAt" = now()
      WHERE "status" = 'open'`,
  )) as [unknown, { rowCount?: number }];
  return meta.rowCount ?? 0;
};

export const readDrive = async (driveId: string): Promise<DriveRow | null> => {
  const rows = await sequelize.query<DriveRow>(`SELECT * FROM "browserDrives" WHERE "id" = $1`, {
    bind: [driveId],
    type: QueryTypes.SELECT,
  });
  return rows[0] ?? null;
};

export const readDrivesOfSession = async (sessionId: string): Promise<Array<DriveRow>> =>
  sequelize.query<DriveRow>(
    `SELECT * FROM "browserDrives" WHERE "sessionId" = $1 ORDER BY "startedAt"`,
    { bind: [sessionId], type: QueryTypes.SELECT },
  );
