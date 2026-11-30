import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type {
  PlanLimitReport,
  PlanLimits,
  PlanWindow,
  PlanWindowName,
} from '../../../shared/validation/PlanLimits';
import type { UsageReport, WeekReport } from '../../../shared/validation/UsageStats';

/*
 * The history of an account's plan-limit windows (table planLimitReports, migration 97) and the
 * current week read from its newest weekly report, which the Usage page splits across rows to show
 * each row's share of the week.
 *
 * planLimits.ts hands every report here from its serialized queue, so reports land in the order
 * they were noted. A window's figures are stored when they differ from the newest stored row for
 * that account and window (percent or resetsAt changed, or no row yet); unchanged figures, and a
 * window the report does not name, store nothing.
 */

const WINDOWS: ReadonlyArray<PlanWindowName> = ['fiveHour', 'sevenDay'];

const storeWindow = async (
  accountId: number,
  window: PlanWindowName,
  figures: PlanWindow,
  measuredAt: string,
): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "planLimitReports" ("accountId", "window", "percent", "resetsAt", "measuredAt")
     SELECT $1, $2, $3, $4::timestamptz, $5
      WHERE NOT EXISTS (
        SELECT 1 FROM (
          SELECT "percent", "resetsAt" FROM "planLimitReports"
           WHERE "accountId" = $1 AND "window" = $2
           ORDER BY "measuredAt" DESC, "id" DESC LIMIT 1
        ) AS "newest"
        WHERE "newest"."percent" = $3 AND "newest"."resetsAt" IS NOT DISTINCT FROM $4::timestamptz
      )`,
    {
      bind: [accountId, window, figures.percent, figures.resetsAt, measuredAt],
      type: QueryTypes.INSERT,
    },
  );
};

/*
 * Stores each window of the report whose figures changed since the account's newest one. Each
 * window is written under its own guard: a failed write is logged with the account and the window
 * and the other window still writes.
 */
export const recordReport = async (accountId: number, limits: PlanLimits): Promise<void> => {
  for (const window of WINDOWS) {
    const figures = limits[window];
    if (figures === null) continue;
    try {
      await storeWindow(accountId, window, figures, limits.measuredAt);
    } catch (error: unknown) {
      console.error(`Recording the ${window} window for account ${accountId} failed`, error);
    }
  }
};

interface ReportRow {
  id: string;
  window: PlanWindowName;
  percent: number;
  resetsAt: Date | null;
  measuredAt: Date;
}

/** The account's newest `limit` reports, newest first. */
export const listReports = async (
  accountId: number,
  limit: number,
): Promise<Array<PlanLimitReport>> => {
  const rows = await sequelize.query<ReportRow>(
    `SELECT "id", "window", "percent", "resetsAt", "measuredAt" FROM "planLimitReports"
      WHERE "accountId" = $1 ORDER BY "measuredAt" DESC, "id" DESC LIMIT $2`,
    { bind: [accountId, limit], type: QueryTypes.SELECT },
  );
  return rows.map(({ id, window, percent, resetsAt, measuredAt }) => ({
    id: Number(id),
    window,
    percent,
    resetsAt: resetsAt === null ? null : resetsAt.toISOString(),
    measuredAt: measuredAt.toISOString(),
  }));
};

// A weekly report's tokens, in SQL over a report aliased r: the account's usage from the start of
// the report's own window (resetsAt minus 7 days) to when it was read; 0 for a report with no
// resetsAt, which places no window.
const SAMPLE_TOKENS = `(SELECT coalesce(sum(u."inputTokens"::bigint + u."outputTokens"
                                            + u."cacheReadTokens" + u."cacheCreationTokens"), 0)
                          FROM "usage" u
                         WHERE u."accountId" = r."accountId"
                           AND u."createdAt" >= r."resetsAt" - interval '7 days'
                           AND u."createdAt" <= r."measuredAt")`;

/*
 * The account's current week for the Usage page's shares: its newest weekly report, with the
 * week's tokens (the account's input, output, cache read and cache write tokens from the report's
 * resetsAt minus 7 days up to its measuredAt; thinking is already inside output). The page shows a
 * row's share as the report's percent times the row's tokens over these tokens, so the shares of
 * rows that cover the report's week add up to the reported percent.
 *
 * Null (the page shows no share) with no weekly report read by `now`, when the newest one names no
 * reset (it places no week) or its reset has passed (it describes a week that is over; the next
 * report starts the new one), and when the week holds no tokens (nothing to divide by). Only the
 * newest report is read: older weeks never enter the figure.
 *
 * Interrupted generations are missing from the usage table (parked.md, "A stopped generation's
 * tokens and cost are reported as zero"), so the week's tokens run slightly low in weeks with many
 * interrupts, and shares slightly high.
 *
 * O(1) queries; the token sum scans the account's usage rows of one week.
 */
export const currentWeekReport = async (
  accountId: number,
  now: Date,
): Promise<WeekReport | null> => {
  const [newest] = await sequelize.query<
    Pick<ReportRow, 'percent' | 'resetsAt' | 'measuredAt'> & { tokens: string }
  >(
    `SELECT r."percent", r."resetsAt", r."measuredAt", ${SAMPLE_TOKENS} AS "tokens"
       FROM "planLimitReports" r
      WHERE r."accountId" = $1 AND r."window" = 'sevenDay' AND r."measuredAt" <= $2
      ORDER BY r."measuredAt" DESC, r."id" DESC LIMIT 1`,
    { bind: [accountId, now.toISOString()], type: QueryTypes.SELECT },
  );
  if (newest === undefined || newest.resetsAt === null || newest.resetsAt <= now) return null;
  const tokens = Number(newest.tokens);
  if (tokens === 0) return null;
  return {
    percent: newest.percent,
    tokens,
    resetsAt: newest.resetsAt.toISOString(),
    measuredAt: newest.measuredAt.toISOString(),
  };
};

/*
 * The account's newest `limit` weekly reports, newest first, each with its week's tokens (see
 * SAMPLE_TOKENS), for the Usage page's list of reports. A report read after `now` is left out, as
 * currentWeekReport leaves it out.
 */
export const listWeeklyReports = async (
  accountId: number,
  limit: number,
  now: Date,
): Promise<Array<UsageReport>> => {
  const rows = await sequelize.query<Omit<ReportRow, 'window'> & { tokens: string }>(
    `SELECT r."id", r."percent", r."resetsAt", r."measuredAt", ${SAMPLE_TOKENS} AS "tokens"
       FROM "planLimitReports" r
      WHERE r."accountId" = $1 AND r."window" = 'sevenDay' AND r."measuredAt" <= $3
      ORDER BY r."measuredAt" DESC, r."id" DESC LIMIT $2`,
    { bind: [accountId, limit, now.toISOString()], type: QueryTypes.SELECT },
  );
  return rows.map(({ id, percent, resetsAt, measuredAt, tokens }) => {
    const counted = resetsAt === null ? null : Number(tokens);
    return {
      id: Number(id),
      percent,
      resetsAt: resetsAt === null ? null : resetsAt.toISOString(),
      measuredAt: measuredAt.toISOString(),
      tokens: counted,
      tokensPer1: counted === null || percent === 0 ? null : counted / percent,
    };
  });
};
