import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

export type RunTarget =
  | { kind: 'run'; runId: number }
  | { kind: 'workflowBranch'; workflow: string; branch: string; since: Date };

export interface RunWatch {
  id: number;
  userId: number;
  sessionId: string;
  projectId: number;
  repositorySlug: string;
  target: RunTarget;
  since: Date;
}

interface WatchRow {
  id: number;
  userId: number;
  sessionId: string;
  projectId: number;
  repositorySlug: string;
  runId: string | null;
  workflow: string | null;
  branch: string | null;
  since: Date;
}

const watchOf = (row: WatchRow): RunWatch => ({
  id: Number(row.id),
  userId: Number(row.userId),
  sessionId: row.sessionId,
  projectId: Number(row.projectId),
  repositorySlug: row.repositorySlug,
  since: row.since,
  target:
    row.runId === null
      ? {
          kind: 'workflowBranch',
          workflow: row.workflow ?? '',
          branch: row.branch ?? '',
          since: row.since,
        }
      : { kind: 'run', runId: Number(row.runId) },
});

export interface NewWatch {
  userId: number;
  sessionId: string;
  projectId: number;
  repositorySlug: string;
  target: RunTarget;
}
export const insertWatch = async (watch: NewWatch): Promise<boolean> => {
  const { target } = watch;
  const inserted = await sequelize.query<{ id: string }>(
    `INSERT INTO "ciRunWatches"
       ("userId", "sessionId", "projectId", "repositorySlug", "runId", "workflow", "branch", "since")
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, now()))
     ON CONFLICT ("sessionId", "runId") WHERE "runId" IS NOT NULL DO NOTHING
     RETURNING "id"`,
    {
      bind: [
        watch.userId,
        watch.sessionId,
        watch.projectId,
        watch.repositorySlug,
        target.kind === 'run' ? target.runId : null,
        target.kind === 'workflowBranch' ? target.workflow : null,
        target.kind === 'workflowBranch' ? target.branch : null,
        target.kind === 'workflowBranch' ? target.since.toISOString() : null,
      ],
      type: QueryTypes.SELECT,
    },
  );
  return inserted.length > 0;
};

export const pendingWatches = async (): Promise<Array<RunWatch>> => {
  const rows = await sequelize.query<WatchRow>(
    `SELECT "id", "userId", "sessionId", "projectId", "repositorySlug", "runId", "workflow",
            "branch", "since"
       FROM "ciRunWatches" ORDER BY "id"`,
    { type: QueryTypes.SELECT },
  );
  return rows.map(watchOf);
};
export const bindWatchToRun = async (watchId: number, runId: number): Promise<boolean> => {
  const bound = await sequelize.query<{ id: string }>(
    `UPDATE "ciRunWatches" SET "runId" = $2
      WHERE "id" = $1
        AND NOT EXISTS (
          SELECT 1 FROM "ciRunWatches" AS "other"
           WHERE "other"."sessionId" = "ciRunWatches"."sessionId" AND "other"."runId" = $2)
      RETURNING "id"`,
    { bind: [watchId, runId], type: QueryTypes.SELECT },
  );
  if (bound.length > 0) return true;
  await deleteWatch(watchId);
  return false;
};

export const deleteWatch = async (watchId: number): Promise<void> => {
  await sequelize.query(`DELETE FROM "ciRunWatches" WHERE "id" = $1`, {
    bind: [watchId],
    type: QueryTypes.DELETE,
  });
};

const STALE_AFTER_DAYS = 7;

export const purgeStaleWatches = async (): Promise<void> => {
  await sequelize.query(
    `DELETE FROM "ciRunWatches" WHERE "since" < now() - make_interval(days => $1)`,
    { bind: [STALE_AFTER_DAYS], type: QueryTypes.DELETE },
  );
};
