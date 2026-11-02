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

/** A trigger's moment as the card says it: "Mon, Nov 9, 9:00 AM" in the browser's time zone. */
export const momentLabel = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
};

/** A moment as a datetime-local input holds it: "2026-11-09T09:00" in the browser's time zone. */
export const localInputValue = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/**
 * A datetime-local input's value as an ISO time that keeps the owner's offset
 * ("2026-11-09T09:00:00+01:00"), so the hub reads the moment the owner meant. Null when the text
 * is not a moment.
 */
export const localIso = (local: string): string | null => {
  const date = new Date(local);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const behind = -date.getTimezoneOffset();
  const offset = `${behind < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(behind) / 60))}:${pad(Math.abs(behind) % 60)}`;
  return `${localInputValue(local)}:00${offset}`;
};

/** A history line's time:the clock for today, the month and day for an earlier one. */
export const historyTimeLabel = (iso: string, now: number = Date.now()): string => {
  const date = new Date(iso);
  const today = new Date(now);
  return date.toDateString() === today.toDateString()
    ? `${pad(date.getHours())}:${pad(date.getMinutes())}`
    : `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
