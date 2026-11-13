import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { UsageRangeName } from '../../../shared/validation/UsageStats';
import type { Bounds } from './range';
import { HOUR, daysIn } from './range';

/*
 * The ranges of the Rules and picker tab (shared/validation/UsagePicker.ts). The picker's calls
 * belong to the user, not to an account, so there is no weekly limit window to anchor `week`: it
 * runs from Monday 00:00 in the caller's time zone to now, `last` is the calendar week before it,
 * and each range is compared with the same stretch of the week (or day) before. Local midnight and
 * Monday are worked out by the database in `tz`, so a week with a clock change in it is a local week
 * all the same. `tz` must have passed checkTimeZone (range.ts).
 *
 * The answer is the same Bounds the other tabs use, with no account (accountId null) and weekStart
 * the Monday; only the buckets and spans are read from it.
 */

interface Anchors {
  midnight: Date;
  yesterday: Date;
  dayAgo: Date;
  monday: Date;
  lastMonday: Date;
  weekBeforeLast: Date;
  weekAgo: Date;
  first: Date | null;
}

/** The range for the user's calls of one purpose at `now`. */
export const resolvePickerRange = async (
  { userId, purpose }: { userId: number; purpose: string },
  name: UsageRangeName,
  tz: string,
  now: Date,
): Promise<Bounds> => {
  const local = `($2::timestamptz AT TIME ZONE $3::text)`;
  const [anchors] = await sequelize.query<Anchors>(
    `SELECT date_trunc('day', ${local}) AT TIME ZONE $3::text AS "midnight",
            (date_trunc('day', ${local}) - interval '1 day') AT TIME ZONE $3::text AS "yesterday",
            (${local} - interval '1 day') AT TIME ZONE $3::text AS "dayAgo",
            date_trunc('week', ${local}) AT TIME ZONE $3::text AS "monday",
            (date_trunc('week', ${local}) - interval '1 week') AT TIME ZONE $3::text
              AS "lastMonday",
            (date_trunc('week', ${local}) - interval '2 weeks') AT TIME ZONE $3::text
              AS "weekBeforeLast",
            (${local} - interval '1 week') AT TIME ZONE $3::text AS "weekAgo",
            CASE WHEN $4::boolean THEN
              (SELECT min(m."createdAt") FROM "modelCalls" m
                WHERE m."userId" = $1 AND m."purpose" = $5::text)
            END AS "first"`,
    {
      bind: [userId, now.toISOString(), tz, name === 'all', purpose],
      type: QueryTypes.SELECT,
    },
  );
  if (anchors === undefined) throw new Error('The range query returned no row');
  const base = { accountId: null, tz, to: now, weekStart: anchors.monday };
  if (name === 'today') {
    return {
      ...base,
      name,
      from: anchors.midnight,
      previous: { from: anchors.yesterday, to: anchors.dayAgo },
      bucket: {
        size: 'hour',
        start: anchors.midnight,
        count: Math.max(1, Math.ceil((now.getTime() - anchors.midnight.getTime()) / HOUR)),
      },
    };
  }
  if (name === 'week') {
    return {
      ...base,
      name,
      from: anchors.monday,
      previous: { from: anchors.lastMonday, to: anchors.weekAgo },
      bucket: { size: 'day', start: anchors.monday, count: daysIn(anchors.monday, now) },
    };
  }
  if (name === 'last') {
    return {
      ...base,
      name,
      from: anchors.lastMonday,
      to: anchors.monday,
      previous: { from: anchors.weekBeforeLast, to: anchors.lastMonday },
      bucket: { size: 'day', start: anchors.lastMonday, count: 7 },
    };
  }
  const start = anchors.first ?? now;
  return {
    ...base,
    name,
    from: null,
    previous: null,
    bucket: { size: 'day', start, count: daysIn(start, now) },
  };
};
