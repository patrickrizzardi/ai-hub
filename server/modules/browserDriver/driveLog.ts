import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

export interface DriveRoute {
  route: string;
  at: string;
}

export type DriveKind = 'script' | 'manual';

export interface DriveRow {
  id: string;
  userId: number;
  sessionId: string | null;
  projectId: number | null;
  prNumber: number | null;
  prHeadSha: string | null;
  kind: DriveKind;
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
  kind: DriveKind;
}

export const insertOpenDrive = async (start: DriveStart): Promise<string> => {
  const rows = await sequelize.query<{ id: string }>(
    `INSERT INTO "browserDrives" ("userId", "sessionId", "projectId", "prNumber", "prHeadSha", "kind")
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING "id"`,
    {
      bind: [
        start.userId,
        start.sessionId,
        start.projectId,
        start.prNumber,
        start.prHeadSha,
        start.kind,
      ],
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

interface FinishedDrive {
  userId: number;
  projectId: number | null;
  prNumber: number | null;
  prHeadSha: string | null;
}

export type DriveFinishedListener = (drive: FinishedDrive) => void;

let driveFinished: DriveFinishedListener = () => undefined;

export const setDriveFinishedListener = (next: DriveFinishedListener): void => {
  driveFinished = next;
};

export const finishDrive = async (
  driveId: string,
  outcome: {
    status: 'finished' | 'failed';
    endReason: string;
    artifactId: string | null;
  },
): Promise<void> => {
  const ended = await sequelize.query<FinishedDrive>(
    `UPDATE "browserDrives"
        SET "status" = $2, "endReason" = $3, "artifactId" = $4, "endedAt" = now()
      WHERE "id" = $1 AND "status" = 'open'
  RETURNING "userId", "projectId", "prNumber", "prHeadSha"`,
    {
      bind: [driveId, outcome.status, outcome.endReason, outcome.artifactId],
      type: QueryTypes.SELECT,
    },
  );
  const [drive] = ended;
  if (drive === undefined || outcome.status !== 'finished') return;
  try {
    driveFinished(drive);
  } catch (error) {
    console.error(`Telling the hub that drive ${driveId} finished failed`, error);
  }
};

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
