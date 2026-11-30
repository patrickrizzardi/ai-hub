/** A finished run's length as the banner writes it: "5m 2s", "0m 4s", "62m 5s". Whole seconds, minutes unbounded. */
export const formatRunDuration = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1_000));
  return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
};

/**
 * The next scheduled start after a run that began at `startedAt`: the first moment strictly after it
 * when the UTC clock reads `runTime` ('HH:MM', as the hub validates it). It matches server/modules/
 * backup/due.ts, which starts a run once the day's time has passed and no run began since. O(1).
 */
export const nextRunAfter = (startedAt: Date, runTime: string): Date => {
  const [hours, minutes] = runTime.split(':').map(Number);
  const sameDay = Date.UTC(
    startedAt.getUTCFullYear(),
    startedAt.getUTCMonth(),
    startedAt.getUTCDate(),
    hours,
    minutes,
  );
  return new Date(sameDay > startedAt.getTime() ? sameDay : sameDay + 86_400_000);
};
