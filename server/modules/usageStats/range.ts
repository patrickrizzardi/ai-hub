import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import type { UsageRange, UsageRangeName } from '../../../shared/validation/UsageStats';

/*
 * The Usage page's ranges (shared/validation/UsageStats.ts has the definitions): turns a range
 * name, the caller's time zone and the time of the request into the instants every query of the
 * page sums between. Each span is half open, [from, to).
 */

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const WEEK = 7 * DAY;

export interface Span {
  from: Date;
  to: Date;
}

export interface Bounds {
  // the account every figure counts (accounts.ts usageAccountId); null for a user with none
  accountId: number | null;
  name: UsageRangeName;
  // the caller's IANA time zone, which passed checkTimeZone
  tz: string;
  // null for `all`
  from: Date | null;
  to: Date;
  // what the tiles compare with; null for `all`
  previous: Span | null;
  // the start of the account's current weekly limit window, which the weekly chart is drawn from
  weekStart: Date;
  // the sparkline's buckets
  bucket: { size: 'hour' | 'day'; start: Date; count: number };
}

let zones: Promise<Set<string>> | null = null;

// The time zone names the database can compute in, read once per process (a failed read is tried
// again on the next request).
const knownZones = async (): Promise<Set<string>> => {
  zones ??= sequelize
    .query<{ name: string }>('SELECT "name" FROM pg_timezone_names', { type: QueryTypes.SELECT })
    .then((rows) => new Set(rows.map(({ name }) => name)))
    .catch((error: unknown) => {
      zones = null;
      throw error;
    });
  return zones;
};

const ZONE_MESSAGE = 'Must be an IANA time zone, such as Europe/London';

/** Throws ValiError (a 400 on `tz`) unless the database knows the zone. */
export const checkTimeZone = async (tz: string): Promise<void> => {
  const known = await knownZones();
  v.parse(
    v.object({
      tz: v.pipe(
        v.string(),
        v.check((name) => known.has(name), ZONE_MESSAGE),
      ),
    }),
    { tz },
  );
};

/*
 * The weekly window `now` falls in, from the reset a report gave: that reset's window is
 * [resetsAt - 7 days, resetsAt), and a reset already past (or one more than a week ahead) moves it
 * by whole weeks until it holds `now`. With no reset, the last 7 days.
 */
export const weeklyWindowStart = (resetsAt: Date | null, now: Date): Date => {
  if (resetsAt === null) return new Date(now.getTime() - WEEK);
  const start = resetsAt.getTime() - WEEK;
  const weeks = Math.floor((now.getTime() - start) / WEEK);
  return new Date(start + weeks * WEEK);
};

/** The whole days from `from` to `to`, rounded up, at least 1: how many sparkline buckets it takes. */
export const daysIn = (from: Date, to: Date): number =>
  Math.max(1, Math.ceil((to.getTime() - from.getTime()) / DAY));

interface Anchors {
  midnight: Date;
  yesterday: Date;
  dayAgo: Date;
  resetsAt: Date | null;
  first: Date | null;
}

/*
 * The newest weekly reset an account's reports gave, read by a time, as an SQL subquery: `account`
 * and `now` are the expressions for the account's id and the time. Null with none.
 */
export const newestReset = (account: string, now: string): string =>
  `(SELECT r."resetsAt" FROM "planLimitReports" r
     WHERE r."accountId" = ${account} AND r."window" = 'sevenDay' AND r."resetsAt" IS NOT NULL
       AND r."measuredAt" <= ${now}
     ORDER BY r."measuredAt" DESC, r."id" DESC LIMIT 1)`;

/*
 * The range's bounds for the account at `now`. Local midnight, and the same time a day before, are
 * worked out by the database in `tz` (a day across a clock change is 23 or 25 hours long). The
 * weekly reset is the account's newest weekly report's that was read by `now` and gave one.
 * `accountId` must be the caller's (accounts.ts usageAccountId), and `tz` must have passed
 * checkTimeZone.
 */
export const resolveRange = async (
  accountId: number | null,
  name: UsageRangeName,
  tz: string,
  now: Date,
): Promise<Bounds> => {
  const [anchors] = await sequelize.query<Anchors>(
    `SELECT date_trunc('day', $2::timestamptz AT TIME ZONE $3::text) AT TIME ZONE $3::text
              AS "midnight",
            (date_trunc('day', $2::timestamptz AT TIME ZONE $3::text) - interval '1 day')
              AT TIME ZONE $3::text AS "yesterday",
            (($2::timestamptz AT TIME ZONE $3::text) - interval '1 day') AT TIME ZONE $3::text
              AS "dayAgo",
            ${newestReset('$1::bigint', '$2::timestamptz')} AS "resetsAt",
            CASE WHEN $4::boolean THEN
              (SELECT min(u."createdAt") FROM "usage" u WHERE u."accountId" = $1::bigint)
            END AS "first"`,
    { bind: [accountId, now.toISOString(), tz, name === 'all'], type: QueryTypes.SELECT },
  );
  if (anchors === undefined) throw new Error('The range query returned no row');
  const weekStart = weeklyWindowStart(anchors.resetsAt, now);
  const shift = (date: Date, ms: number): Date => new Date(date.getTime() - ms);
  if (name === 'today') {
    return {
      accountId,
      name,
      tz,
      from: anchors.midnight,
      to: now,
      previous: { from: anchors.yesterday, to: anchors.dayAgo },
      weekStart,
      bucket: {
        size: 'hour',
        start: anchors.midnight,
        count: Math.max(1, Math.ceil((now.getTime() - anchors.midnight.getTime()) / HOUR)),
      },
    };
  }
  if (name === 'week') {
    return {
      accountId,
      name,
      tz,
      from: weekStart,
      to: now,
      previous: { from: shift(weekStart, WEEK), to: shift(now, WEEK) },
      weekStart,
      bucket: { size: 'day', start: weekStart, count: daysIn(weekStart, now) },
    };
  }
  if (name === 'last') {
    const from = shift(weekStart, WEEK);
    return {
      accountId,
      name,
      tz,
      from,
      to: weekStart,
      previous: { from: shift(from, WEEK), to: from },
      weekStart,
      bucket: { size: 'day', start: from, count: 7 },
    };
  }
  const start = anchors.first ?? now;
  return {
    accountId,
    name,
    tz,
    from: null,
    to: now,
    previous: null,
    weekStart,
    bucket: { size: 'day', start, count: daysIn(start, now) },
  };
};

/** The range as an answer carries it. */
export const rangeOf = (bounds: Bounds): UsageRange => ({
  name: bounds.name,
  from: bounds.from === null ? null : bounds.from.toISOString(),
  to: bounds.to.toISOString(),
  previous:
    bounds.previous === null
      ? null
      : { from: bounds.previous.from.toISOString(), to: bounds.previous.to.toISOString() },
});
