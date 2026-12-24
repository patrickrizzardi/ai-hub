import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { proofCountsOf } from '../../../shared/validation/DoorVerdict';
import type { TouchedEntry } from '../../../shared/validation/DoorVerdict';
import type { PullCi, PullProof, StoredPull } from '../../../shared/validation/PullList';
import type { ListedPull } from '../pullList';

interface PullDbRow {
  number: number;
  title: string;
  state: StoredPull['state'];
  draft: boolean;
  updatedAt: Date;
  endedAt: Date | null;
  headSha: string;
  headRef: string;
  headRepoSlug: string | null;
  baseRef: string;
  body: string;
  htmlUrl: string;
  labels: Array<string>;
  ciStatus: PullCi['status'];
  ciPassed: number;
  ciFailed: number;
  ciPending: number;
  ciSkipped: number;
  ciHeadSha: string;
  ciFailedChecks: Array<string>;
  ciCheckedAt: Date | null;
  syncedAt: Date;
  holdReason: string | null;
  openedBy: string | null;
  touchedEntries: Array<TouchedEntry> | null;
}

export interface StoredPullDetail extends StoredPull {
  ciCheckedAt: Date | null;
  body: string;
  headRepoSlug: string | null;
  labels: Array<string>;
}

const DETAIL_SELECT = `SELECT "p"."number", "p"."state", "p"."draft", "p"."title", "p"."body",
    "p"."htmlUrl", "p"."headSha", "p"."headRef", "p"."headRepoSlug", "p"."baseRef", "p"."labels",
    "p"."updatedAt", "p"."endedAt", "p"."ciStatus", "p"."ciPassed", "p"."ciFailed", "p"."ciPending",
    "p"."ciSkipped", "p"."ciHeadSha", "p"."ciFailedChecks", "p"."ciCheckedAt", "p"."syncedAt",
    "hold"."reason" AS "holdReason", "opener"."name" AS "openedBy",
    "verdict"."touchedEntries" AS "touchedEntries"
  FROM "githubPulls" AS "p"
  LEFT JOIN "githubPullHolds" AS "hold"
    ON "hold"."projectId" = "p"."projectId" AND "hold"."number" = "p"."number"
   AND "hold"."headSha" = "p"."headSha"
  LEFT JOIN LATERAL (
    SELECT "a"."name" FROM "sessionPulls" AS "sp"
      JOIN "sessions" AS "s" ON "s"."id" = "sp"."sessionId" AND "s"."userId" = "sp"."userId"
      JOIN "agents" AS "a" ON "a"."id" = "s"."agentId" AND "a"."userId" = "s"."userId"
     WHERE "sp"."userId" = "p"."userId" AND "sp"."projectId" = "p"."projectId"
       AND "sp"."prNumber" = "p"."number"
  ) AS "opener" ON true
  LEFT JOIN LATERAL (
    SELECT "d"."inputs"->'touchedEntries' AS "touchedEntries" FROM "prDoorVerdicts" AS "d"
     WHERE "d"."projectId" = "p"."projectId" AND "d"."prNumber" = "p"."number"
       AND "d"."headSha" = "p"."headSha"
  ) AS "verdict" ON true`;

const proofOf = (entries: Array<TouchedEntry> | null): PullProof | null =>
  entries === null ? null : proofCountsOf(entries);

const detailOf = (row: PullDbRow): StoredPullDetail => ({
  number: Number(row.number),
  title: row.title,
  state: row.state,
  draft: row.draft,
  updatedAt: row.updatedAt.toISOString(),
  endedAt: row.endedAt === null ? null : row.endedAt.toISOString(),
  headSha: row.headSha,
  headRef: row.headRef,
  baseRef: row.baseRef,
  htmlUrl: row.htmlUrl,
  body: row.body,
  headRepoSlug: row.headRepoSlug,
  labels: row.labels,
  ciCheckedAt: row.ciCheckedAt,
  ci: {
    status: row.ciStatus,
    passed: row.ciPassed,
    failed: row.ciFailed,
    pending: row.ciPending,
    skipped: row.ciSkipped,
    headSha: row.ciHeadSha,
    failedChecks: row.ciFailedChecks,
  },
  syncedAt: row.syncedAt.toISOString(),
  proof: proofOf(row.touchedEntries),
  holdReason: row.holdReason,
  openedBy: row.openedBy,
});

export const storedPullOf = (detail: StoredPullDetail): StoredPull => ({
  number: detail.number,
  title: detail.title,
  state: detail.state,
  draft: detail.draft,
  updatedAt: detail.updatedAt,
  endedAt: detail.endedAt,
  headSha: detail.headSha,
  headRef: detail.headRef,
  baseRef: detail.baseRef,
  htmlUrl: detail.htmlUrl,
  ci: detail.ci,
  syncedAt: detail.syncedAt,
  proof: detail.proof,
  holdReason: detail.holdReason,
  openedBy: detail.openedBy,
});

export const storedPulls = async (
  userId: number,
  projectId: number,
  states?: ReadonlyArray<StoredPull['state']>,
): Promise<Array<StoredPullDetail>> => {
  const rows = await sequelize.query<PullDbRow>(
    `${DETAIL_SELECT}
      WHERE "p"."userId" = $1 AND "p"."projectId" = $2
        AND ($3::text[] IS NULL OR "p"."state" = ANY($3::text[]))
      ORDER BY "p"."updatedAt" DESC, "p"."number" DESC`,
    {
      bind: [userId, projectId, states === undefined ? null : [...states]],
      type: QueryTypes.SELECT,
    },
  );
  return rows.map(detailOf);
};

const CLOSED_ROWS_LISTED = 300;

export const storedPullsForList = async (
  userId: number,
  projectId: number,
): Promise<Array<StoredPullDetail>> => {
  const rows = await sequelize.query<PullDbRow>(
    `${DETAIL_SELECT}
      WHERE "p"."userId" = $1 AND "p"."projectId" = $2 AND ("p"."state" = 'open' OR "p"."number" IN (
        SELECT "number" FROM "githubPulls"
         WHERE "userId" = $1 AND "projectId" = $2 AND "state" <> 'open'
         ORDER BY "updatedAt" DESC, "number" ASC LIMIT ${CLOSED_ROWS_LISTED}))
      ORDER BY ("p"."state" <> 'open'), "p"."updatedAt" DESC, "p"."number" ASC`,
    { bind: [userId, projectId], type: QueryTypes.SELECT },
  );
  return rows.map(detailOf);
};

export const storedPullsAtHead = async (
  userId: number,
  projectId: number,
  headSha: string,
): Promise<Array<StoredPullDetail>> => {
  const rows = await sequelize.query<PullDbRow>(
    `${DETAIL_SELECT}
      WHERE "p"."userId" = $1 AND "p"."projectId" = $2 AND "p"."state" = 'open'
        AND "p"."headSha" = $3`,
    { bind: [userId, projectId, headSha], type: QueryTypes.SELECT },
  );
  return rows.map(detailOf);
};

export const storedPullsOfBranch = async (
  userId: number,
  projectId: number,
  branch: string,
  alsoNumber: number | null,
): Promise<Array<StoredPullDetail>> => {
  const rows = await sequelize.query<PullDbRow>(
    `${DETAIL_SELECT}
      WHERE "p"."userId" = $1 AND "p"."projectId" = $2
        AND ("p"."headRef" = $3 OR "p"."number" = $4::integer)
      ORDER BY "p"."number" DESC`,
    { bind: [userId, projectId, branch, alsoNumber], type: QueryTypes.SELECT },
  );
  return rows.map(detailOf);
};

export const storedPullsByNumber = async (
  userId: number,
  projectId: number,
  numbers: ReadonlyArray<number>,
  states?: ReadonlyArray<StoredPull['state']>,
): Promise<Array<StoredPullDetail>> => {
  const rows = await sequelize.query<PullDbRow>(
    `${DETAIL_SELECT}
      WHERE "p"."userId" = $1 AND "p"."projectId" = $2 AND "p"."number" = ANY($3::int[])
        AND ($4::text[] IS NULL OR "p"."state" = ANY($4::text[]))
      ORDER BY "p"."updatedAt" DESC, "p"."number" DESC`,
    {
      bind: [userId, projectId, [...numbers], states === undefined ? null : [...states]],
      type: QueryTypes.SELECT,
    },
  );
  return rows.map(detailOf);
};

export interface ProjectSync {
  syncedAt: Date;
  closedListedAt: Date | null;
  closedTruncated: boolean;
}

export const projectSync = async (
  userId: number,
  projectId: number,
): Promise<ProjectSync | null> => {
  const rows = await sequelize.query<ProjectSync>(
    `SELECT "syncedAt", "closedListedAt", "closedTruncated" FROM "githubPullSyncs"
      WHERE "userId" = $1 AND "projectId" = $2`,
    { bind: [userId, projectId], type: QueryTypes.SELECT },
  );
  return rows[0] ?? null;
};

export interface ProjectSyncState {
  syncedAt: Date | null;
  closedTruncated: boolean;
  syncFailing: boolean;
}

export const projectSyncState = async (
  userId: number,
  projectId: number,
): Promise<ProjectSyncState> => {
  const [row] = await sequelize.query<ProjectSyncState>(
    `SELECT "sync"."syncedAt", COALESCE("sync"."closedTruncated", false) AS "closedTruncated",
            "failure"."projectId" IS NOT NULL AS "syncFailing"
       FROM (SELECT $1::bigint AS "userId", $2::bigint AS "projectId") AS "asked"
       LEFT JOIN "githubPullSyncs" AS "sync"
         ON "sync"."userId" = "asked"."userId" AND "sync"."projectId" = "asked"."projectId"
       LEFT JOIN "githubPullSyncFailures" AS "failure"
         ON "failure"."userId" = "asked"."userId" AND "failure"."projectId" = "asked"."projectId"`,
    { bind: [userId, projectId], type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new Error('The sync state read returned no row');
  return row;
};

export const markProjectSyncFailed = async (userId: number, projectId: number): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "githubPullSyncFailures" ("projectId", "userId", "failedAt")
     VALUES ($1, $2, now())
     ON CONFLICT ("projectId") DO UPDATE SET "failedAt" = now()`,
    { bind: [projectId, userId], type: QueryTypes.INSERT },
  );
};

export const markProjectSynced = async (
  userId: number,
  projectId: number,
  closedListing: { truncated: boolean } | null,
): Promise<void> => {
  await sequelize.query(
    `DELETE FROM "githubPullSyncFailures" WHERE "userId" = $1 AND "projectId" = $2`,
    { bind: [userId, projectId], type: QueryTypes.DELETE },
  );
  await sequelize.query(
    `INSERT INTO "githubPullSyncs" ("projectId", "userId", "syncedAt", "closedListedAt", "closedTruncated")
     VALUES ($1, $2, now(), CASE WHEN $3::boolean THEN now() END, $4::boolean)
     ON CONFLICT ("projectId") DO UPDATE SET "syncedAt" = now(),
       "closedListedAt" = CASE WHEN $3::boolean THEN now() ELSE "githubPullSyncs"."closedListedAt" END,
       "closedTruncated" = CASE WHEN $3::boolean THEN $4::boolean
                                ELSE "githubPullSyncs"."closedTruncated" END`,
    {
      bind: [projectId, userId, closedListing !== null, closedListing?.truncated ?? false],
      type: QueryTypes.INSERT,
    },
  );
};

export interface PullFields {
  number: number;
  state: StoredPull['state'];
  draft: boolean;
  title: string;
  body: string;
  htmlUrl: string;
  headSha: string;
  headRef: string;
  headRepoSlug: string | null;
  baseRef: string;
  labels: ReadonlyArray<string>;
  updatedAt: string;
  endedAt: string | null;
}

export const fieldsOfListed = (pull: ListedPull): PullFields => ({
  number: pull.number,
  state: pull.state,
  draft: pull.draft,
  title: pull.title,
  body: pull.body,
  htmlUrl: pull.htmlUrl,
  headSha: pull.headSha,
  headRef: pull.headRef,
  headRepoSlug: pull.headRepoSlug,
  baseRef: pull.baseRef,
  labels: pull.labels,
  updatedAt: pull.updatedAt,
  endedAt: pull.endedAt,
});

export const upsertPull = async (
  userId: number,
  projectId: number,
  fields: PullFields,
): Promise<boolean> => {
  if (Number.isNaN(Date.parse(fields.updatedAt))) {
    throw new Error(`GitHub gave pull request #${fields.number} no readable updated_at`);
  }
  const rows = await sequelize.query<{ changed: boolean }>(
    `WITH previous AS (
       SELECT "state", "draft", "title", "body", "htmlUrl", "headSha", "headRef", "headRepoSlug",
              "baseRef", "labels", "updatedAt", "endedAt"
         FROM "githubPulls" WHERE "projectId" = $2 AND "number" = $3
     ), written AS (
       INSERT INTO "githubPulls" ("userId", "projectId", "number", "state", "draft", "title", "body",
         "htmlUrl", "headSha", "headRef", "headRepoSlug", "baseRef", "labels", "updatedAt", "endedAt",
         "syncedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::timestamptz,
         $15::timestamptz, now())
       ON CONFLICT ("projectId", "number") DO UPDATE SET
         "state" = EXCLUDED."state", "draft" = EXCLUDED."draft", "title" = EXCLUDED."title",
         "body" = EXCLUDED."body", "htmlUrl" = EXCLUDED."htmlUrl", "headSha" = EXCLUDED."headSha",
         "headRef" = EXCLUDED."headRef", "headRepoSlug" = EXCLUDED."headRepoSlug",
         "baseRef" = EXCLUDED."baseRef", "labels" = EXCLUDED."labels",
         "updatedAt" = EXCLUDED."updatedAt", "endedAt" = EXCLUDED."endedAt", "syncedAt" = now(),
         "ciStatus" = CASE WHEN "githubPulls"."headSha" = EXCLUDED."headSha"
                           THEN "githubPulls"."ciStatus" ELSE 'none' END,
         "ciPassed" = CASE WHEN "githubPulls"."headSha" = EXCLUDED."headSha"
                           THEN "githubPulls"."ciPassed" ELSE 0 END,
         "ciFailed" = CASE WHEN "githubPulls"."headSha" = EXCLUDED."headSha"
                           THEN "githubPulls"."ciFailed" ELSE 0 END,
         "ciPending" = CASE WHEN "githubPulls"."headSha" = EXCLUDED."headSha"
                            THEN "githubPulls"."ciPending" ELSE 0 END,
         "ciSkipped" = CASE WHEN "githubPulls"."headSha" = EXCLUDED."headSha"
                            THEN "githubPulls"."ciSkipped" ELSE 0 END,
         "ciHeadSha" = CASE WHEN "githubPulls"."headSha" = EXCLUDED."headSha"
                            THEN "githubPulls"."ciHeadSha" ELSE '' END,
         "ciFailedChecks" = CASE WHEN "githubPulls"."headSha" = EXCLUDED."headSha"
                                 THEN "githubPulls"."ciFailedChecks" ELSE '[]'::jsonb END,
         "ciCheckedAt" = CASE WHEN "githubPulls"."headSha" = EXCLUDED."headSha"
                              THEN "githubPulls"."ciCheckedAt" END
       WHERE "githubPulls"."updatedAt" <= EXCLUDED."updatedAt"
       RETURNING "githubPulls".*
     )
     SELECT (
       NOT EXISTS (SELECT 1 FROM previous) OR EXISTS (
         SELECT 1 FROM previous
          WHERE previous."state" <> written."state" OR previous."draft" <> written."draft"
             OR previous."title" <> written."title" OR previous."body" <> written."body"
             OR previous."htmlUrl" <> written."htmlUrl" OR previous."headSha" <> written."headSha"
             OR previous."headRef" <> written."headRef" OR previous."baseRef" <> written."baseRef"
             OR previous."headRepoSlug" IS DISTINCT FROM written."headRepoSlug"
             OR previous."labels" <> written."labels" OR previous."updatedAt" <> written."updatedAt"
             OR previous."endedAt" IS DISTINCT FROM written."endedAt")
     ) AS "changed" FROM written`,
    {
      bind: [
        userId,
        projectId,
        fields.number,
        fields.state,
        fields.draft,
        fields.title,
        fields.body,
        fields.htmlUrl,
        fields.headSha,
        fields.headRef,
        fields.headRepoSlug,
        fields.baseRef,
        JSON.stringify(fields.labels),
        fields.updatedAt,
        fields.endedAt,
      ],
      type: QueryTypes.SELECT,
    },
  );
  return rows.some((row) => row.changed);
};

export interface CiCounts {
  status: PullCi['status'];
  passed: number;
  failed: number;
  pending: number;
  skipped: number;
  failedChecks: Array<string>;
}

export const writeCiAtHead = async (
  userId: number,
  projectId: number,
  headSha: string,
  ci: CiCounts,
): Promise<Array<number>> => {
  const rows = await sequelize.query<{ number: number; changed: boolean }>(
    `WITH previous AS (
       SELECT "number", "ciStatus", "ciPassed", "ciFailed", "ciPending", "ciSkipped", "ciHeadSha",
              "ciFailedChecks"
         FROM "githubPulls"
        WHERE "userId" = $1 AND "projectId" = $2 AND "headSha" = $3 AND "state" = 'open'
     ), written AS (
       UPDATE "githubPulls" SET "ciStatus" = $4, "ciPassed" = $5, "ciFailed" = $6, "ciPending" = $7,
         "ciSkipped" = $8, "ciFailedChecks" = $9::jsonb, "ciHeadSha" = $3, "ciCheckedAt" = now()
        WHERE "userId" = $1 AND "projectId" = $2 AND "headSha" = $3 AND "state" = 'open'
       RETURNING "number", "ciStatus", "ciPassed", "ciFailed", "ciPending", "ciSkipped", "ciHeadSha",
         "ciFailedChecks"
     )
     SELECT written."number", (
       previous."ciStatus" <> written."ciStatus" OR previous."ciPassed" <> written."ciPassed"
       OR previous."ciFailed" <> written."ciFailed" OR previous."ciPending" <> written."ciPending"
       OR previous."ciSkipped" <> written."ciSkipped" OR previous."ciHeadSha" <> written."ciHeadSha"
       OR previous."ciFailedChecks" <> written."ciFailedChecks"
     ) AS "changed" FROM written JOIN previous ON previous."number" = written."number"`,
    {
      bind: [
        userId,
        projectId,
        headSha,
        ci.status,
        ci.passed,
        ci.failed,
        ci.pending,
        ci.skipped,
        JSON.stringify(ci.failedChecks),
      ],
      type: QueryTypes.SELECT,
    },
  );
  return rows.filter((row) => row.changed).map((row) => Number(row.number));
};
