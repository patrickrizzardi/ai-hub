import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { JobCounts } from '../../../shared/validation/Scheduler';

/*
 * A job's three outcome counts, its run count and its average tokens. One SQL fragment, shared by
 * the job views (all of a job's runs) and the By job table (a range), so the two never count
 * differently. Skipped and missed runs have no outcome and no tokens, so the split and the average
 * leave them out; unfinished is a run that reported no outcome or failed.
 */
export const COUNT_COLUMNS = `
  count(*)::int AS "runs",
  (count(*) FILTER (WHERE "r"."outcome" = 'nothingFound'))::int AS "nothingFound",
  (count(*) FILTER (WHERE "r"."outcome" = 'reportedFindings'))::int AS "reportedFindings",
  (count(*) FILTER (WHERE "r"."outcome" = 'madeChanges'))::int AS "madeChanges",
  (count(*) FILTER (WHERE "r"."outcome" IN ('unreported', 'failed')))::int AS "unfinished",
  (count(*) FILTER (WHERE "r"."status" = 'skipped'))::int AS "skipped",
  (count(*) FILTER (WHERE "r"."status" = 'missed'))::int AS "missed",
  (avg("r"."totalTokens") FILTER (WHERE "r"."status" = 'ran' AND "r"."settledAt" IS NOT NULL
    AND "r"."totalTokens" IS NOT NULL))::float8 AS "averageTokens"`;

export interface CountsRow {
  runs: number;
  nothingFound: number;
  reportedFindings: number;
  madeChanges: number;
  unfinished: number;
  skipped: number;
  missed: number;
  averageTokens: number | null;
}

export const NO_RUNS: JobCounts = {
  runs: 0,
  nothingFound: 0,
  reportedFindings: 0,
  madeChanges: 0,
  unfinished: 0,
  skipped: 0,
  missed: 0,
  averageTokens: null,
};

export const countsOfRow = (row: CountsRow): JobCounts => ({
  runs: row.runs,
  nothingFound: row.nothingFound,
  reportedFindings: row.reportedFindings,
  madeChanges: row.madeChanges,
  unfinished: row.unfinished,
  skipped: row.skipped,
  missed: row.missed,
  averageTokens: row.averageTokens === null ? null : Math.round(row.averageTokens),
});

// The counts of each of the user's jobs among `jobIds`, by job id; a job with no runs is absent.
export const countsOfJobs = async (
  userId: number,
  jobIds: ReadonlyArray<number>,
): Promise<Map<number, JobCounts>> => {
  if (jobIds.length === 0) return new Map();
  const rows = await sequelize.query<CountsRow & { jobId: number }>(
    `SELECT "r"."jobId", ${COUNT_COLUMNS} FROM "scheduledRuns" AS "r"
     WHERE "r"."userId" = :userId AND "r"."jobId" IN (:jobIds) GROUP BY "r"."jobId"`,
    { replacements: { userId, jobIds: [...jobIds] }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.jobId, countsOfRow(row)]));
};
