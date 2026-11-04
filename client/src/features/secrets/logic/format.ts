import { formatAgo } from '@/lib/duration';

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (value: number): string => String(value).padStart(2, '0');

/** "14 Sep" in the browser's time zone. */
export const dayMonth = (iso: string): string => {
  const date = new Date(iso);
  return `${date.getDate()} ${months[date.getMonth()] ?? ''}`;
};

/**
 * An expiry's day: "31 Jan". Expiries are saved as midnight UTC of the day picked, so the day is
 * read in UTC and never shifts to the day before for an owner west of Greenwich.
 */
export const expiryDay = (iso: string): string => {
  const date = new Date(iso);
  return `${date.getUTCDate()} ${months[date.getUTCMonth()] ?? ''}`;
};

/** The date input's value for a saved expiry ("2027-01-31"), read in UTC as `expiryDay` is. */
export const expiryInputValue = (iso: string | null): string =>
  iso === null ? '' : iso.slice(0, 10);

/** What a date input's day is saved as: midnight UTC of that day. Null for an empty input. */
export const expiryIso = (day: string): string | null => (day === '' ? null : `${day}T00:00:00Z`);

/** A change log line's time: the clock for today, "2 Nov" for an earlier day. */
export const whenLabel = (iso: string, now: number): string => {
  const date = new Date(iso);
  return date.toDateString() === new Date(now).toDateString()
    ? `${pad(date.getHours())}:${pad(date.getMinutes())}`
    : dayMonth(iso);
};

/** When a value was last read by the hub: "never" before the first read. */
export const lastUsedLabel = (iso: string | null, now: number): string =>
  iso === null ? 'never' : formatAgo(now - Date.parse(iso));

/** "ai-hub", "ai-hub and Docs site", "ai-hub, Storefront and Docs site". */
export const listNames = (names: ReadonlyArray<string>): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;
