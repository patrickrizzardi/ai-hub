import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type {
  DoorReason,
  DoorVerdictKind,
  DoorVerdictView,
} from '../../../shared/validation/DoorVerdict';

/*
 * The stored verdicts ("prDoorVerdicts", migration 156), one row per (project, pull request, head
 * SHA). saveVerdict replaces the row of the head it is given and touches no other head's.
 */

export interface DriveProof {
  id: string;
  artifactId: string | null;
  routes: Array<string>;
}

export interface VerdictInputs {
  prState: string;
  changedFileCount: number;
  // at most the first CHANGED_FILES_KEPT paths
  changedFiles: Array<string>;
  labels: Array<string>;
  ci: { checks: ReadonlyArray<{ name: string; verdict: string }>; running: number };
  featureMap: { state: 'ok' | 'missing' | 'unreadable'; entryIds: Array<string> };
  drives: Array<DriveProof>;
}

export const CHANGED_FILES_KEPT = 500;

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
  reasons: row.reasons,
  drives: row.inputs.drives,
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

// The finished drives of a pull request at a head commit (a drive may have logged a shortened SHA).
export const finishedDrivesAt = async (
  userId: number,
  projectId: number,
  prNumber: number,
  headSha: string,
): Promise<Array<DriveProof>> => {
  const rows = await sequelize.query<{
    id: string;
    artifactId: string | null;
    routes: Array<{ route: string }>;
  }>(
    `SELECT "id", "artifactId", "routes" FROM "browserDrives"
      WHERE "userId" = $1 AND "projectId" = $2 AND "prNumber" = $3 AND "status" = 'finished'
        AND "prHeadSha" IS NOT NULL AND starts_with($4, "prHeadSha")
      ORDER BY "startedAt"`,
    { bind: [userId, projectId, prNumber, headSha], type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    id: row.id,
    artifactId: row.artifactId,
    routes: row.routes.map((entry) => entry.route),
  }));
};
