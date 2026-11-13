import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type {
  PlanLimitReport,
  PlanLimits,
  PlanWindow,
  PlanWindowName,
  TokensPerPercent,
} from '../../../shared/validation/PlanLimits';
import type { UsageReport } from '../../../shared/validation/UsageStats';

/*
 * The history of an account's plan-limit windows (table planLimitReports, migration 97) and what
 * the hub learns from it: how many tokens one percent of the weekly window holds, which the Usage
 * page divides a row's tokens by to show its share of the week.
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

const NEEDED = 5;

// A weekly report's tokens, in SQL over a report aliased r: the account's usage from the start of
// the report's own window (resetsAt minus 7 days) to when it was read; 0 for a report with no
// resetsAt, which places no window.
const SAMPLE_TOKENS = `(SELECT coalesce(sum(u."inputTokens"::bigint + u."outputTokens"
                                            + u."cacheReadTokens" + u."cacheCreationTokens"), 0)
                          FROM "usage" u
                         WHERE u."accountId" = r."accountId"
                           AND u."createdAt" >= r."resetsAt" - interval '7 days'
                           AND u."createdAt" <= r."measuredAt")`;

// The CLI reports a whole percent, so a report under this is mostly rounding and is no sample.
const MIN_PERCENT = 5;

/*
 * How many tokens one percent of the account's weekly window holds, from the weekly reports the
 * hub had read by `now`. Each sevenDay report of at least 5% with a known reset is a sample: its
 * tokens are the account's usage (input, output, cache read and cache write; thinking is already
 * inside output) from the start of its own window (resetsAt minus 7 days) up to when it was read,
 * and its ratio is those tokens over its percent. The estimate pools them (all the samples' tokens
 * over all their percents); spread is the sample standard deviation of their ratios. Below five
 * samples the answer is `learning`, with no estimate.
 *
 * Interrupted generations are missing from the usage table (parked.md, "A stopped generation's
 * tokens and cost are reported as zero"), so the estimate runs slightly low in weeks with many
 * interrupts, and shares divided by it slightly high.
 */
export const tokensPerPercent = async (accountId: number, now: Date): Promise<TokensPerPercent> => {
  const samples = await sequelize.query<{ percent: number; tokens: string }>(
    `SELECT r."percent", ${SAMPLE_TOKENS} AS "tokens"
       FROM "planLimitReports" r
      WHERE r."accountId" = $1 AND r."window" = 'sevenDay' AND r."percent" >= $2
        AND r."resetsAt" IS NOT NULL AND r."measuredAt" <= $3`,
    { bind: [accountId, MIN_PERCENT, now.toISOString()], type: QueryTypes.SELECT },
  );
  const reports = samples.length;
  const learning: TokensPerPercent = {
    state: 'learning',
    tokensPer1: null,
    spread: null,
    reports,
    needed: NEEDED,
  };
  if (reports < NEEDED) {
    return learning;
  }
  let tokens = 0;
  let percents = 0;
  const ratios = samples.map((sample) => {
    const sampleTokens = Number(sample.tokens);
    tokens += sampleTokens;
    percents += sample.percent;
    return sampleTokens / sample.percent;
  });
  // Samples whose windows hold no usage at all are no calibration: a zero estimate would divide
  // every row's tokens by nothing.
  if (tokens === 0) {
    return learning;
  }
  const mean = ratios.reduce((sum, ratio) => sum + ratio, 0) / reports;
  const variance = ratios.reduce((sum, ratio) => sum + (ratio - mean) ** 2, 0) / (reports - 1);
  return {
    state: 'calibrated',
    tokensPer1: tokens / percents,
    spread: Math.sqrt(variance),
    reports,
    needed: NEEDED,
  };
};

/*
 * The account's newest `limit` weekly reports, newest first, each with the tokens the estimator
 * reads for it (see SAMPLE_TOKENS) and whether it is one of its samples, for the Usage page's list
 * of reports. A report read after `now` is left out, as the estimator leaves it out.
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
      sample: resetsAt !== null && percent >= MIN_PERCENT,
    };
  });
};
