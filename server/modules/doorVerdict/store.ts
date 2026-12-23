import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type {
  CiSummary,
  DoorReason,
  DoorVerdictKind,
  DoorVerdictView,
  DriveProof,
  TouchedEntry,
  WaivedKind,
} from '../../../shared/validation/DoorVerdict';

/*
 * The stored verdicts ("prDoorVerdicts", migration 156), one row per (project, pull request, head
 * SHA). saveVerdict replaces the row of the head it is given and touches no other head's.
 */

export interface VerdictInputs {
  prTitle: string | null;
  prBody?: string | null;
  prState: string;
  baseRef?: string;
  changedFileCount: number;
  // at most the first CHANGED_FILES_KEPT paths
  changedFiles: Array<string>;
  labels: Array<string>;
  ci: CiSummary | null;
  waivedKinds?: Array<WaivedKind>;
  touchedEntries: Array<TouchedEntry>;
  featureMap: { state: 'ok' | 'missing' | 'unreadable'; entryIds: Array<string> };
  drives: Array<Omit<DriveProof, 'kind'> & { kind?: DriveProof['kind'] }>;
}

export const CHANGED_FILES_KEPT = 500;

const KIND_OF_DRIVE_STORED_WITHOUT_ONE: DriveProof['kind'] = 'manual';

export interface VerdictToSave {
  userId: number;
  projectId: number;
  prNumber: number;
  headSha: string;
  verdict: DoorVerdictKind;
  reasons: Array<DoorReason>;
  inputs: VerdictInputs;
}

interface VerdictRow {
  projectId: string;
  prNumber: number;
  headSha: string;
  verdict: DoorVerdictKind;
  reasons: Array<DoorReason>;
  inputs: VerdictInputs;
  computedAt: Date;
}

const viewOf = (row: VerdictRow): DoorVerdictView => ({
  projectId: Number(row.projectId),
  prNumber: row.prNumber,
  headSha: row.headSha,
  verdict: row.verdict,
  prTitle: row.inputs.prTitle,
  prBody: row.inputs.prBody ?? null,
  changedFiles: row.inputs.changedFiles,
  changedFileCount: row.inputs.changedFileCount,
  baseRef: row.inputs.baseRef ?? null,
  reasons: row.reasons,
  waivedKinds: row.inputs.waivedKinds ?? [],
  ci: row.inputs.ci,
  touchedEntries: row.inputs.touchedEntries,
  drives: row.inputs.drives.map((drive) => ({
    ...drive,
    kind: drive.kind ?? KIND_OF_DRIVE_STORED_WITHOUT_ONE,
  })),
  computedAt: row.computedAt.toISOString(),
});

export const saveVerdict = async (save: VerdictToSave): Promise<DoorVerdictView> => {
  const rows = await sequelize.query<VerdictRow>(
    `INSERT INTO "prDoorVerdicts"
       ("userId", "projectId", "prNumber", "headSha", "verdict", "reasons", "inputs")
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
     ON CONFLICT ("projectId", "prNumber", "headSha") DO UPDATE
       SET "verdict" = EXCLUDED."verdict", "reasons" = EXCLUDED."reasons",
           "inputs" = EXCLUDED."inputs", "computedAt" = now()
     RETURNING *`,
    {
      bind: [
        save.userId,
        save.projectId,
        save.prNumber,
        save.headSha,
        save.verdict,
        JSON.stringify(save.reasons),
        JSON.stringify(save.inputs),
      ],
      type: QueryTypes.SELECT,
    },
  );
  const [row] = rows;
  if (row === undefined) throw new Error('The verdict store did not return the saved verdict');
  return viewOf(row);
};

export const storedVerdicts = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<Array<DoorVerdictView>> =>
  (
    await sequelize.query<VerdictRow>(
      `SELECT * FROM "prDoorVerdicts"
        WHERE "userId" = $1 AND "projectId" = $2 AND "prNumber" = $3
        ORDER BY "computedAt" DESC`,
      { bind: [userId, projectId, prNumber], type: QueryTypes.SELECT },
    )
  ).map(viewOf);

// The drives of a pull request at a head commit that have ended, oldest first (a drive may have
// logged a shortened SHA). An open drive is still running and is not listed.
export const drivesAt = async (
  userId: number,
  projectId: number,
  prNumber: number,
  headSha: string,
): Promise<Array<DriveProof>> => {
  const rows = await sequelize.query<{
    id: string;
    kind: DriveProof['kind'];
    status: DriveProof['status'];
    sessionId: string | null;
    startedAt: Date;
    endedAt: Date;
    artifactId: string | null;
    routes: DriveProof['routes'];
  }>(
    `SELECT "id", "kind", "status", "sessionId", "startedAt", "endedAt", "artifactId", "routes"
       FROM "browserDrives"
      WHERE "userId" = $1 AND "projectId" = $2 AND ("prNumber" = $3 OR "prNumber" IS NULL)
        AND "status" <> 'open' AND "prHeadSha" IS NOT NULL AND starts_with($4, "prHeadSha")
      ORDER BY "startedAt"`,
    { bind: [userId, projectId, prNumber, headSha], type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    sessionId: row.sessionId,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt.toISOString(),
    artifactId: row.artifactId,
    routes: row.routes.map(({ route, at }) => ({ route, at })),
  }));
};

// What the sweep needs of a stored verdict to tell whether it is still current.
export interface StoredVerdictState {
  headSha: string;
  baseRef: string | null;
  computedAt: Date;
  labels: Array<string>;
  ci: CiSummary | null;
  waitsForDrive: boolean;
}

// The stored verdicts of some pull requests of one project, by pull request number, newest first.
export const verdictStatesByPull = async (
  userId: number,
  projectId: number,
  prNumbers: ReadonlyArray<number>,
): Promise<Map<number, Array<StoredVerdictState>>> => {
  const rows = await sequelize.query<{ prNumber: number } & StoredVerdictState>(
    `SELECT "prNumber", "headSha", "computedAt", "inputs"->>'baseRef' AS "baseRef",
            COALESCE("inputs"->'labels', '[]'::jsonb) AS "labels", "inputs"->'ci' AS "ci",
            ("verdict" = 'noProof' AND "reasons" @> '[{"kind": "undrivenEntry"}]'::jsonb)
              AS "waitsForDrive"
       FROM "prDoorVerdicts"
      WHERE "userId" = $1 AND "projectId" = $2 AND "prNumber" = ANY($3::int[])
      ORDER BY "computedAt" DESC`,
    { bind: [userId, projectId, [...prNumbers]], type: QueryTypes.SELECT },
  );
  const byPull = new Map<number, Array<StoredVerdictState>>();
  for (const { prNumber, ...state } of rows) {
    byPull.set(prNumber, [...(byPull.get(prNumber) ?? []), state]);
  }
  return byPull;
};

export interface FinishedDriveEnd {
  prHeadSha: string;
  endedAt: Date;
}

interface PullHead {
  number: number;
  headSha: string;
}

interface FinishedDriveGroup {
  prNumber: number | null;
  prHeadSha: string | null;
  driveCount: number;
  endedAt: Date;
}

const finishedDriveGroups = async (
  userId: number,
  projectId: number,
  prNumbers: ReadonlyArray<number>,
): Promise<Array<FinishedDriveGroup>> =>
  sequelize.query<FinishedDriveGroup>(
    `SELECT "prNumber", "prHeadSha", count(*)::int AS "driveCount", max("endedAt") AS "endedAt"
       FROM "browserDrives"
      WHERE "userId" = $1 AND "projectId" = $2 AND "status" = 'finished'
        AND ("prNumber" = ANY($3::int[]) OR ("prNumber" IS NULL AND "prHeadSha" IS NOT NULL))
      GROUP BY "prNumber", "prHeadSha"`,
    { bind: [userId, projectId, [...prNumbers]], type: QueryTypes.SELECT },
  );

const countsForPull = (group: FinishedDriveGroup, pull: PullHead): boolean =>
  group.prNumber === null
    ? group.prHeadSha !== null && pull.headSha.startsWith(group.prHeadSha)
    : group.prNumber === pull.number;

export const finishedDriveCounts = async (
  userId: number,
  projectId: number,
  pulls: ReadonlyArray<PullHead>,
): Promise<Map<number, number>> => {
  const groups = await finishedDriveGroups(
    userId,
    projectId,
    pulls.map(({ number }) => number),
  );
  return new Map(
    pulls.map((pull) => [
      pull.number,
      groups
        .filter((group) => countsForPull(group, pull))
        .reduce((total, group) => total + group.driveCount, 0),
    ]),
  );
};

export const lastFinishedDriveEnds = async (
  userId: number,
  projectId: number,
  pulls: ReadonlyArray<PullHead>,
): Promise<Map<number, Array<FinishedDriveEnd>>> => {
  const groups = await finishedDriveGroups(
    userId,
    projectId,
    pulls.map(({ number }) => number),
  );
  return new Map(
    pulls.map((pull) => [
      pull.number,
      groups.flatMap((group) =>
        group.prHeadSha !== null && countsForPull(group, pull)
          ? [{ prHeadSha: group.prHeadSha, endedAt: group.endedAt }]
          : [],
      ),
    ]),
  );
};
