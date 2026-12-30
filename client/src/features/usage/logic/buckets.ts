import { shortDay, timeOfDay, weekdayDayMonth } from './format';

export type BucketSize = 'hour' | 'day';

export const bucketTitle = (size: BucketSize, from: string, timeZone: string): string =>
  size === 'hour' ? timeOfDay(from, timeZone) : weekdayDayMonth(from, timeZone);

export const bucketAxis = (size: BucketSize, from: string, timeZone: string): string =>
  size === 'hour'
    ? String(Number(timeOfDay(from, timeZone).slice(0, 2)))
    : shortDay(from, timeZone);

const SPARK_LIST_LIMIT = 31;

export const sparkLabel = (
  names: ReadonlyArray<string>,
  values: ReadonlyArray<number>,
  show: (value: number) => string,
  unit: BucketSize,
): string =>
  values.length > SPARK_LIST_LIMIT
    ? `${values.length} ${unit}s, the most ${show(Math.max(0, ...values))}`
    : values.map((value, index) => `${names[index] ?? ''} ${show(value)}`).join(', ');
