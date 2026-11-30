import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Account from '../../database/models/Account';
import { currentWeekReport, listWeeklyReports } from '../claude/planLimitHistory';
import type { PlanWindow } from '../../../shared/validation/PlanLimits';
import type { UsagePoint, UsageSummary, UsageWindow } from '../../../shared/validation/UsageStats';
import type { Bounds, Span } from './range';
import { HOUR, WEEK, rangeOf } from './range';
import { IN_SPAN, RESULT_MS, TOKENS, count, finishedRun, spanBinds } from './sql';

/*
 * The Usage page's header and tiles (shared/validation/UsageStats.ts UsageSummary), for the account
 * the bounds count: its plan-limit windows with their pace, its current week (the newest weekly report) and its
 * list of reports, the four tiles against the previous range, and the weekly chart.
 */

const FIVE_HOURS = 5 * HOUR;
const REPORTS_SHOWN = 14;
const STEP_HOURS = 3;

/*
 * A window with its pace: the percent times the window's length over the part of it that had
 * passed when the report was read. None once the window has reset, or with no reset to place it.
 */
export const windowWithPace = (
  window: PlanWindow | null,
  measuredAt: string,
  length: number,
  now: Date,
): UsageWindow | null => {
  if (window === null) return null;
  let pace: number | null = null;
  if (window.resetsAt !== null) {
    const reset = Date.parse(window.resetsAt);
    const elapsed = Date.parse(measuredAt) - (reset - length);
    if (reset > now.getTime() && elapsed > 0) pace = (window.percent * length) / elapsed;
  }
  return { percent: window.percent, resetsAt: window.resetsAt, measuredAt, pace };
};

interface TotalsRow {
  runs: string;
  tokens: string;
  ms: string;
  findings: string;
  reviews: string;
}

interface TileFigures {
  tokens: number;
  secs: number;
  runs: number;
  findings: number;
  reviews: number;
}

// Every run's figures in the span (the range's own unless given), and the findings of the
// finished verifications among them.
export const spanTotals = async (
  userId: number,
  bounds: Bounds,
  span: Bounds | Span = bounds,
): Promise<TileFigures> => {
  const [row] = await sequelize.query<TotalsRow>(
    `WITH "u" AS (
       SELECT u."sessionId", ${TOKENS} AS "tokens", ${RESULT_MS} AS "durationMs" FROM "usage" u
        WHERE ${IN_SPAN}),
     "runs" AS (SELECT DISTINCT "sessionId" FROM "u"),
     "done" AS (
       SELECT tv."findings" FROM "taskVerifications" tv
         JOIN "runs" r ON r."sessionId" = tv."sessionId"
        WHERE tv."userId" = $1 AND ${finishedRun('tv')})
     SELECT (SELECT count(*) FROM "runs") AS "runs",
            (SELECT coalesce(sum("tokens"), 0) FROM "u") AS "tokens",
            (SELECT coalesce(sum("durationMs"), 0) FROM "u") AS "ms",
            (SELECT coalesce(sum(cardinality("findings")), 0) FROM "done") AS "findings",
            (SELECT count(*) FROM "done") AS "reviews"`,
    { bind: spanBinds(userId, bounds, span), type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new Error('An aggregate query returned no row');
  return {
    tokens: count(row.tokens),
    secs: count(row.ms) / 1000,
    runs: count(row.runs),
    findings: count(row.findings),
    reviews: count(row.reviews),
  };
};

/*
 * Cumulative tokens every 3 hours across the current weekly window (up to now, plus a last point
 * at now) and across the 7 days before it, from one GROUP BY over 3-hour steps of both.
 */
const weeklyChart = async (
  userId: number,
  bounds: Bounds,
  now: Date,
): Promise<UsageSummary['weekly']> => {
  const { weekStart } = bounds;
  const from = new Date(weekStart.getTime() - WEEK);
  const steps = await sequelize.query<{ step: number; tokens: string }>(
    `SELECT floor(extract(epoch FROM u."createdAt" - $2::timestamptz) / ${STEP_HOURS * 3600})::int
              AS "step",
            sum(${TOKENS}) AS "tokens"
       FROM "usage" u WHERE ${IN_SPAN}
      GROUP BY 1`,
    { bind: spanBinds(userId, bounds, { from, to: now }), type: QueryTypes.SELECT },
  );
  const perStep = new Map(steps.map(({ step, tokens }) => [step, Number(tokens)]));
  const weekSteps = (7 * 24) / STEP_HOURS;
  // tokens of the steps [first, first + n)
  const sum = (first: number, n: number): number => {
    let total = 0;
    for (let step = first; step < first + n; step++) total += perStep.get(step) ?? 0;
    return total;
  };
  const previous: Array<UsagePoint> = [];
  for (let n = 0; n <= weekSteps; n++) previous.push({ hour: n * STEP_HOURS, tokens: sum(0, n) });
  const elapsed = (now.getTime() - weekStart.getTime()) / HOUR;
  const current: Array<UsagePoint> = [];
  let n = 0;
  for (; n * STEP_HOURS <= elapsed; n++) {
    current.push({ hour: n * STEP_HOURS, tokens: sum(weekSteps, n) });
  }
  if ((n - 1) * STEP_HOURS < elapsed) {
    current.push({ hour: elapsed, tokens: sum(weekSteps, Math.ceil(elapsed / STEP_HOURS)) });
  }
  return { start: weekStart.toISOString(), current, previous };
};

/** The summary for the range, as of `now` (the request's time). */
export const usageSummary = async (
  userId: number,
  bounds: Bounds,
  now: Date,
): Promise<UsageSummary> => {
  const { accountId } = bounds;
  const [account, week, reports, current, previous, weekly] = await Promise.all([
    accountId === null
      ? null
      : Account.findOne({ where: { id: accountId, userId }, attributes: ['planLimits'] }),
    accountId === null ? null : currentWeekReport(accountId, now).then((report) => ({ report })),
    accountId === null ? [] : listWeeklyReports(accountId, REPORTS_SHOWN, now),
    spanTotals(userId, bounds),
    bounds.previous === null ? null : spanTotals(userId, bounds, bounds.previous),
    weeklyChart(userId, bounds, now),
  ]);
  const limits = account?.planLimits ?? null;
  const tile = (key: keyof TileFigures): { value: number; previous: number | null } => ({
    value: current[key],
    previous: previous === null ? null : previous[key],
  });
  return {
    range: rangeOf(bounds),
    fiveHour:
      limits === null ? null : windowWithPace(limits.fiveHour, limits.measuredAt, FIVE_HOURS, now),
    sevenDay:
      limits === null ? null : windowWithPace(limits.sevenDay, limits.measuredAt, WEEK, now),
    week,
    reports,
    tiles: {
      tokens: tile('tokens'),
      secs: tile('secs'),
      runs: tile('runs'),
      findings: tile('findings'),
      reviews: tile('reviews'),
    },
    weekly,
  };
};
