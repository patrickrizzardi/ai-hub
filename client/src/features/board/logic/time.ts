const pad = (n: number): string => String(n).padStart(2, '0');

/** How long ago, in the shortest word: "now", "12m", "2h", "3d". */
export const sinceLabel = (iso: string, now: number = Date.now()): string => {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) {
    return 'now';
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  return minutes < 60 * 24 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
};

/** "2026-10-31 21:58" in the browser's time zone. */
export const dateTimeLabel = (iso: string): string => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** A history line's time: the clock for today, the month and day for an earlier one. */
export const historyTimeLabel = (iso: string, now: number = Date.now()): string => {
  const date = new Date(iso);
  const today = new Date(now);
  return date.toDateString() === today.toDateString()
    ? `${pad(date.getHours())}:${pad(date.getMinutes())}`
    : `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
