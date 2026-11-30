/*
 * Whether the daily run is due (scheduler.ts), apart from it so it can be read and tested with
 * no database: the time of day (runTime, UTC) has passed today and no run has started since it.
 * O(1).
 */
export const isDue = (options: {
  now: Date;
  runTime: string;
  lastStartedAt: Date | null;
}): boolean => {
  const [hours, minutes] = options.runTime.split(':').map(Number);
  const todaysRun = new Date(
    Date.UTC(
      options.now.getUTCFullYear(),
      options.now.getUTCMonth(),
      options.now.getUTCDate(),
      hours,
      minutes,
    ),
  );
  if (options.now < todaysRun) return false;
  return options.lastStartedAt === null || options.lastStartedAt < todaysRun;
};
