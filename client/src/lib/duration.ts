export const pad = (value: number): string => String(value).padStart(2, '0');

/** How long something has run, as the hub shows it: "0:08", "3:41", "1:02:05". */
export const formatElapsed = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
};

/** How long ago something was: "just now", "4m ago", "3h ago", "2d ago". */
export const formatAgo = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  if (seconds < 45) {
    return 'just now';
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
};

export const agoFrom = (iso: string, now: number): string => formatAgo(now - Date.parse(iso));

/** How long until something happens, largest two units: "now", "12m", "2h 14m", "4d 3h". */
export const formatUntil = (ms: number): string => {
  const minutes = Math.max(0, Math.ceil(ms / 60_000));
  if (minutes === 0) {
    return 'now';
  }
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const rest = minutes % 60;
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
  }
  return `${rest}m`;
};

/** Millionths of a dollar as dollars: "$0.42", "$1.42", "$0.003" under a cent. */
export const formatUsdMicros = (micros: number): string => {
  const dollars = micros / 1_000_000;
  if (dollars > 0 && dollars < 0.01) {
    return `$${dollars.toFixed(3)}`;
  }
  return `$${dollars.toFixed(2)}`;
};

/** A tool call's time as the stream shows it: "0.1s", "3.2s", then minutes and seconds from a minute. */
export const formatCallTime = (ms: number): string =>
  ms < 60_000 ? `${(Math.max(0, ms) / 1_000).toFixed(1)}s` : formatElapsed(ms);

export const formatClockTime = (ms: number, withSeconds = false): string => {
  const date = new Date(ms);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return withSeconds ? `${clock}:${pad(date.getSeconds())}` : clock;
};
