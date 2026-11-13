import { shortDay, timeOfDay, weekdayDayMonth } from './format';

/*
 * What a chart or a small chart calls its buckets (docs/mockups/usage.html, `buckets2`): an hour on
 * Today and a day on every other range, in the user's time zone. The Trends, Tools and Rules and
 * picker tabs name theirs here.
 */

export type BucketSize = 'hour' | 'day';

/** What a bucket is called in a tooltip: an hour ("14:00") or a day ("Mon 9 Nov"). */
export const bucketTitle = (size: BucketSize, from: string, timeZone: string): string =>
  size === 'hour' ? timeOfDay(from, timeZone) : weekdayDayMonth(from, timeZone);

/** What a bucket carries along a chart's bottom edge: the hour ("14") or the day ("Mo 9"). */
export const bucketAxis = (size: BucketSize, from: string, timeZone: string): string =>
  size === 'hour'
    ? String(Number(timeOfDay(from, timeZone).slice(0, 2)))
    : shortDay(from, timeZone);

/** The longest run of buckets whose small chart lists each one in its tooltip. */
const SPARK_LIST_LIMIT = 31;

/** What a row's small chart says: each bucket and its figure, or for a long range only the most. */
export const sparkLabel = (
  names: ReadonlyArray<string>,
  values: ReadonlyArray<number>,
  show: (value: number) => string,
  unit: BucketSize,
): string =>
  values.length > SPARK_LIST_LIMIT
    ? `${values.length} ${unit}s, the most ${show(Math.max(0, ...values))}`
    : values.map((value, index) => `${names[index] ?? ''} ${show(value)}`).join(', ');
