import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { PullCi, StoredPull } from '../../../shared/validation/PullList';
import type { ListedPull } from '../pullList/githubPulls';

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
  ciCheckedAt: Date | null;
  syncedAt: Date;
}

export interface StoredPullDetail extends StoredPull {
  ciCheckedAt: Date | null;
  body: string;
  headRepoSlug: string | null;
  labels: Array<string>;
}

const PULL_COLUMNS = `"number", "state", "draft", "title", "body", "htmlUrl", "headSha", "headRef",
  "headRepoSlug", "baseRef", "labels", "updatedAt", "endedAt", "ciStatus", "ciPassed", "ciFailed",
  "ciPending", "ciSkipped", "ciHeadSha", "ciCheckedAt", "syncedAt"`;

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
  },
  syncedAt: row.syncedAt.toISOString(),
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
});

export const storedPulls = async (
  userId: number,
  projectId: number,
  states?: ReadonlyArray<StoredPull['state']>,
): Promise<Array<StoredPullDetail>> => {
  const rows = await sequelize.query<PullDbRow>(
    `SELECT ${PULL_COLUMNS} FROM "githubPulls"
      WHERE "userId" = $1 AND "projectId" = $2 AND ($3::text[] IS NULL OR "state" = ANY($3::text[]))
      ORDER BY "updatedAt" DESC, "number" DESC`,
    { bind: [userId, projectId, states === undefined ? null : [...states]], type: QueryTypes.SELECT },
  );
  return rows.map(detailOf);
};

const CLOSED_ROWS_LISTED = 300;

// What the pulls list shows: every open pull request and the most recently updated closed or merged ones.
export const storedPullsForList = async (
  userId: number,
  projectId: number,
): Promise<Array<StoredPullDetail>> => {
  const rows = await sequelize.query<PullDbRow>(
    `SELECT * FROM (
       (SELECT ${PULL_COLUMNS} FROM "githubPulls"
         WHERE "userId" = $1 AND "projectId" = $2 AND "state" = 'open')
       UNION ALL
       (SELECT ${PULL_COLUMNS} FROM "githubPulls"
         WHERE "userId" = $1 AND "projectId" = $2 AND "state" <> 'open'
         ORDER BY "updatedAt" DESC, "number" ASC LIMIT ${CLOSED_ROWS_LISTED})
     ) AS "listed" ORDER BY ("state" <> 'open'), "updatedAt" DESC, "number" ASC`,
    { bind: [userId, projectId], type: QueryTypes.SELECT },
  );
  return rows.map(detailOf);
};

export const storedPull = async (
  userId: number,
  projectId: number,
  number: number,
): Promise<StoredPullDetail | null> => {
  const rows = await sequelize.query<PullDbRow>(
    `SELECT ${PULL_COLUMNS} FROM "githubPulls"
      WHERE "userId" = $1 AND "projectId" = $2 AND "number" = $3`,
    { bind: [userId, projectId, number], type: QueryTypes.SELECT },
  );
  const [row] = rows;
  return row === undefined ? null : detailOf(row);
};

export const storedPullsAtHead = async (
  userId: number,
  projectId: number,
  headSha: string,
): Promise<Array<StoredPullDetail>> => {
  const rows = await sequelize.query<PullDbRow>(
    `SELECT ${PULL_COLUMNS} FROM "githubPulls"
      WHERE "userId" = $1 AND "projectId" = $2 AND "state" = 'open' AND "headSha" = $3`,
    { bind: [userId, projectId, headSha], type: QueryTypes.SELECT },
  );
  return rows.map(detailOf);
};

export interface ProjectSync {
  syncedAt: Date;
  closedListedAt: Date | null;
  closedTruncated: boolean;
}

export const projectSync = async (userId: number, projectId: number): Promise<ProjectSync | null> => {
  const rows = await sequelize.query<ProjectSync>(
    `SELECT "syncedAt", "closedListedAt", "closedTruncated" FROM "githubPullSyncs"
      WHERE "userId" = $1 AND "projectId" = $2`,
    { bind: [userId, projectId], type: QueryTypes.SELECT },
  );
  return rows[0] ?? null;
};

export const markProjectSynced = async (
  userId: number,
  projectId: number,
  closedListing: { truncated: boolean } | null,
): Promise<void> => {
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

// What the pull request's own fields are; the CI columns are written only by writeCi.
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

/*
 * Writes a pull request's own fields. A delivery older than what is stored (by GitHub's updated_at)
 * changes nothing; an equal one only refreshes syncedAt, so a redelivery is a no-op. A new head
 * resets the CI columns, since the counts belonged to the old head. Answers the stored row when
 * anything but syncedAt changed (the caller publishes it), else null.
 */
export const upsertPull = async (
  userId: number,
  projectId: number,
  fields: PullFields,
): Promise<StoredPullDetail | null> => {
  if (Number.isNaN(Date.parse(fields.updatedAt))) {
    throw new Error(`GitHub gave pull request #${fields.number} no readable updated_at`);
  }
  const rows = await sequelize.query<PullDbRow & { changed: boolean }>(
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
         "ciCheckedAt" = CASE WHEN "githubPulls"."headSha" = EXCLUDED."headSha"
                              THEN "githubPulls"."ciCheckedAt" END
       WHERE "githubPulls"."updatedAt" <= EXCLUDED."updatedAt"
       RETURNING ${PULL_COLUMNS}
     )
     SELECT written.*, (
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
  const [row] = rows;
  return row === undefined || !row.changed ? null : detailOf(row);
};

export interface CiCounts {
  status: PullCi['status'];
  passed: number;
  failed: number;
  pending: number;
  skipped: number;
}

// Writes the CI of a head onto every stored open pull request at that head; answers the rows whose CI changed.
export const writeCiAtHead = async (
  userId: number,
  projectId: number,
  headSha: string,
  ci: CiCounts,
): Promise<Array<StoredPullDetail>> => {
  const rows = await sequelize.query<PullDbRow & { changed: boolean }>(
    `WITH previous AS (
       SELECT "number", "ciStatus", "ciPassed", "ciFailed", "ciPending", "ciSkipped", "ciHeadSha"
         FROM "githubPulls"
        WHERE "userId" = $1 AND "projectId" = $2 AND "headSha" = $3 AND "state" = 'open'
     ), written AS (
       UPDATE "githubPulls" SET "ciStatus" = $4, "ciPassed" = $5, "ciFailed" = $6, "ciPending" = $7,
         "ciSkipped" = $8, "ciHeadSha" = $3, "ciCheckedAt" = now()
        WHERE "userId" = $1 AND "projectId" = $2 AND "headSha" = $3 AND "state" = 'open'
       RETURNING ${PULL_COLUMNS}
     )
     SELECT written.*, (
       previous."ciStatus" <> written."ciStatus" OR previous."ciPassed" <> written."ciPassed"
       OR previous."ciFailed" <> written."ciFailed" OR previous."ciPending" <> written."ciPending"
       OR previous."ciSkipped" <> written."ciSkipped" OR previous."ciHeadSha" <> written."ciHeadSha"
     ) AS "changed" FROM written JOIN previous ON previous."number" = written."number"`,
    {
      bind: [userId, projectId, headSha, ci.status, ci.passed, ci.failed, ci.pending, ci.skipped],
      type: QueryTypes.SELECT,
    },
  );
  return rows.filter((row) => row.changed).map(detailOf);
};

export const openNumbersOf = async (userId: number, projectId: number): Promise<Array<number>> => {
  const rows = await sequelize.query<{ number: number }>(
    `SELECT "number" FROM "githubPulls"
      WHERE "userId" = $1 AND "projectId" = $2 AND "state" = 'open'`,
    { bind: [userId, projectId], type: QueryTypes.SELECT },
  );
  return rows.map((row) => Number(row.number));
};
