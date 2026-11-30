import { isDue } from './due';
import { runBackup } from './run';
import { failInterruptedRun, loadRunConfig, runsInThisEnvironment } from './settings';

/*
 * The daily run. A tick every minute asks whether a run is due and starts one; it needs no cron
 * and survives a restart, because "due" is decided from the stored time of the last run's start.
 *
 * A run is due when the backup is fully set up, the hub runs in production (APP_ENV, settings.ts)
 * and the time of day (runTime, UTC) has passed today with no run started since it. A hub that
 * was down at that time starts the run when it is back; a backup set up after the time today runs
 * on the next tick; a failed run is not retried before tomorrow.
 *
 * One hub process runs this. A second process on the same database cannot start a second run: the
 * claim in settings.ts (claimRun) lets one in.
 */

const TICK_MS = 60_000;

let ticking = false;

const tick = async (): Promise<void> => {
  if (ticking || !runsInThisEnvironment()) return;
  ticking = true;
  try {
    const config = await loadRunConfig();
    if (config.target === null || config.isRunning) return;
    if (!isDue({ now: new Date(), runTime: config.runTime, lastStartedAt: config.lastStartedAt })) {
      return;
    }
    await runBackup({ config });
  } catch (error) {
    // runBackup records its own failures; this is a failure to read the settings at all
    console.error('The database backup tick failed', error);
  } finally {
    ticking = false;
  }
};

// Closes a run the last process left going; called once at start, before the hub answers.
export const closeInterruptedBackup = async (): Promise<void> => {
  if (await failInterruptedRun(new Date())) {
    console.warn('Closed a database backup run the last hub process left going');
  }
};

export const startBackupScheduler = (): void => {
  setInterval(() => {
    tick().catch((error: unknown) => {
      console.error('The database backup tick failed', error);
    });
  }, TICK_MS).unref();
};
