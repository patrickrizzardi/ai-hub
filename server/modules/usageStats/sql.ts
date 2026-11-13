import { verdicts } from '../../../shared/validation/Verification';
import type { Bounds, Span } from './range';

/*
 * SQL the Usage page's queries share. Each query binds $1 the user's id, $2 the span's start (null
 * for no start), $3 its end and $4 the account the page counts (null for a user with no account, so
 * nothing matches), and reads the usage table as `u`. A query's own binds start at $5.
 */

/*
 * Whether a verifier run (a row of taskVerifications, aliased `alias`) is finished: it gave a
 * verdict, pass or fail. A run whose verdict is 'none' (it failed, stopped or could not start) or
 * NULL (still going) reviewed nothing: it counts in no finished-run figure, no finding and no rate
 * over finished runs, and still counts in runs, tokens and time. Every Usage tab uses this one
 * condition (shared/validation/Verification.ts isFinishedRun is its TypeScript twin).
 */
export const finishedRun = (alias: string): string =>
  `${alias}."verdict" IN (${verdicts.map((verdict) => `'${verdict}'`).join(', ')})`;

// A usage row's tokens: the four counted kinds; thinkingTokens is already inside outputTokens.
export const TOKENS = `(u."inputTokens"::bigint + u."outputTokens" + u."cacheReadTokens"
                         + u."cacheCreationTokens")`;

// The account's usage rows in the span: the (accountId, createdAt) index serves it. The account is
// checked to be the user's before any query runs (accounts.ts usageAccountId) and again here, so
// an account of another user matches no row whatever the caller passed.
export const IN_SPAN = `u."accountId" = (SELECT x."id" FROM "accounts" x
                                          WHERE x."id" = $4::bigint AND x."userId" = $1)
   AND ($2::timestamptz IS NULL OR u."createdAt" >= $2::timestamptz)
   AND u."createdAt" < $3::timestamptz`;

/** The binds IN_SPAN reads: the range's own span, or `span` (the comparison, a chart's stretch). */
export const spanBinds = (
  userId: number,
  bounds: Bounds,
  span: Bounds | Span = bounds,
): [number, string | null, string, number | null] => [
  userId,
  span.from === null ? null : span.from.toISOString(),
  span.to.toISOString(),
  bounds.accountId,
];

/*
 * Whether a usage row is its result's lead row, for a SELECT over `usage u` (it is a window
 * function, so it goes in a select list, never inside an aggregate). durationMs, durationApiMs,
 * ttftMs, numTurns and terminalReason describe the whole result and repeat on each of its model
 * rows, so they are counted on the lead row alone: the row with the most tokens, the lowest id on a
 * tie. Every row of a result is written at once (claude/usage.ts recordUsage), so they all fall in
 * the same span. The lead row's model is the result's model.
 */
export const LEAD = `(row_number() OVER (PARTITION BY u."resultUuid"
                                       ORDER BY ${TOKENS} DESC, u."id") = 1)`;

// A usage row's share of its result's wall time: the result's durationMs on its lead row, 0 on
// every other model row of it.
export const RESULT_MS = `CASE WHEN ${LEAD} THEN u."durationMs" ELSE 0 END`;

/*
 * A row of `runs` and its last result, for a run `r` of a session `s`: LEFT JOINs that yield
 * w."accountId" and w."terminalReason" of the newest usage row of its session written from its
 * start up to the next run's start (null for both when it wrote none). A turn keeps the account it
 * started on, so every usage row of the run carries the same one.
 */
export const RUN_RESULT = `LEFT JOIN LATERAL (
     SELECT n."startedAt" AS "next" FROM "runs" n
      WHERE n."sessionId" = r."sessionId" AND n."id" > r."id"
      ORDER BY n."id" LIMIT 1) nx ON true
   LEFT JOIN LATERAL (
     SELECT x."accountId", x."terminalReason" FROM "usage" x
      WHERE x."sessionId" = r."sessionId" AND x."createdAt" >= r."startedAt"
        AND (nx."next" IS NULL OR x."createdAt" < nx."next")
      ORDER BY x."createdAt" DESC, x."id" DESC LIMIT 1) w ON true`;

/*
 * The account a run (r, joined with RUN_RESULT) ran on. A run records no account, so it is its
 * usage rows'; a run that wrote none (one that failed or was stopped before its first result)
 * takes the account its session ran on last (sessions.accountId), which for an older run of a
 * session that has since moved accounts is the later account (.claude/plans/parked.md, "A run
 * records no account").
 */
export const RUN_ACCOUNT = `coalesce(w."accountId", s."accountId")`;

// The account IN_SPAN counts, when it is the user's: compare a row's account with this.
export const SPAN_ACCOUNT = `(SELECT x."id" FROM "accounts" x WHERE x."id" = $4::bigint AND x."userId" = $1)`;

/*
 * Average, median and 95th percentile of `expr` over a group's rows, as the columns
 * "<name>Avg", "<name>Med" and "<name>P95" (null with no rows). The percentiles are nearest rank
 * (percentile_disc): the smallest value at least that share of the rows reach. `filter` limits the
 * rows counted.
 */
export const spreadColumns = (expr: string, name: string, filter = 'true'): string =>
  `avg(${expr}) FILTER (WHERE ${filter}) AS "${name}Avg",
   percentile_disc(0.5) WITHIN GROUP (ORDER BY ${expr}) FILTER (WHERE ${filter}) AS "${name}Med",
   percentile_disc(0.95) WITHIN GROUP (ORDER BY ${expr}) FILTER (WHERE ${filter}) AS "${name}P95"`;

// The three columns spreadColumns yields, as Postgres returns them.
export type SpreadColumns<Name extends string> = Record<
  `${Name}Avg` | `${Name}Med` | `${Name}P95`,
  string | number | null
>;

/** A spread read back from its columns; null when the group had no row to count. */
export const spreadOf = <Name extends string>(
  row: SpreadColumns<Name>,
  name: Name,
  scale = 1,
): { avg: number; median: number; p95: number } | null => {
  const avg = row[`${name}Avg`];
  const median = row[`${name}Med`];
  const p95 = row[`${name}P95`];
  if (avg === null || median === null || p95 === null) return null;
  return { avg: Number(avg) / scale, median: Number(median) / scale, p95: Number(p95) / scale };
};

// Counts and sums of bigint come back from Postgres as text.
export const count = (value: string | number | null): number =>
  value === null ? 0 : Number(value);
