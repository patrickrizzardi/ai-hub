import { backupInterval } from '../githubEvents';
import { isFinished, readRun } from './runRead';
import { runReport } from './runReport';
import { bindWatchToRun, deleteWatch, pendingWatches, purgeStaleWatches } from './store';
import type { RunWatch } from './store';
import type { RunWatchDeps } from './types';

const COLLECT_INTERVAL_MS = 30_000;
const VERIFIED_COLLECT_INTERVAL_MS = 10 * 60_000;
const GIVE_UP_AFTER_HOURS = 24;
const GIVE_UP_AFTER_MS = GIVE_UP_AFTER_HOURS * 60 * 60 * 1000;

const lastWarning = new Map<number, string>();

const warnOnce = (watchId: number, problem: string): void => {
  if (lastWarning.get(watchId) === problem) return;
  lastWarning.set(watchId, problem);
  console.warn(`Run watch ${watchId} could not be collected yet: ${problem}`);
};

const deliver = async (deps: RunWatchDeps, watch: RunWatch, text: string): Promise<void> => {
  await deps.deliver(watch.userId, watch.sessionId, text);
  await deleteWatch(watch.id);
  lastWarning.delete(watch.id);
};

const watchedName = (watch: RunWatch): string =>
  watch.target.kind === 'run'
    ? `run ${watch.target.runId}`
    : `the next run of ${watch.target.workflow} on ${watch.target.branch}`;

const collectWatch = async (deps: RunWatchDeps, watch: RunWatch): Promise<boolean> => {
  const token = await deps.tokenOf(watch.userId);
  const lookup = await readRun(token, watch.repositorySlug, watch.target);
  const tooOld = Date.now() - watch.since.getTime() > GIVE_UP_AFTER_MS;
  if (lookup.kind === 'gone') {
    await deliver(
      deps,
      watch,
      `GitHub no longer has ${watchedName(watch)} in ${watch.repositorySlug} (not found: it may have been deleted), so there is no result.`,
    );
    return true;
  }
  if (lookup.kind === 'notStartedYet') {
    if (tooOld) {
      await deliver(
        deps,
        watch,
        `${watchedName(watch)} in ${watch.repositorySlug} did not start in ${GIVE_UP_AFTER_HOURS} hours, so the hub stopped watching.`,
      );
      return true;
    }
    return false;
  }
  if (watch.target.kind === 'workflowBranch') {
    const bound = await bindWatchToRun(watch.id, lookup.run.runId);
    if (!bound) return false;
  }
  if (!isFinished(lookup.run)) {
    if (tooOld) {
      await deliver(
        deps,
        watch,
        await deps.textFor(watch.userId, (fence) =>
          [
            `Run ${lookup.run.runId} in ${watch.repositorySlug} was still ${fence(lookup.run.status)} after ${GIVE_UP_AFTER_HOURS} hours, so the hub stopped watching. ${fence(lookup.run.url)}`,
          ].join('\n'),
        ),
      );
      return true;
    }
    return false;
  }
  await deliver(
    deps,
    watch,
    await deps.textFor(watch.userId, async (fence) =>
      runReport(deps, { token, slug: watch.repositorySlug }, lookup.run, fence),
    ),
  );
  return true;
};

const lastCollectedAt = new Map<number, number>();

const dueForBackup = (watch: RunWatch): boolean => {
  const collectedAt = lastCollectedAt.get(watch.id);
  if (collectedAt === undefined) return true;
  const everyMs = backupInterval(watch.projectId, {
    verifiedMs: VERIFIED_COLLECT_INTERVAL_MS,
    unverifiedMs: COLLECT_INTERVAL_MS,
  });
  return Date.now() - collectedAt >= everyMs;
};

// What a pass collects: the backup pass takes every watch that is due on its timer; a delivery
// names the project (and the run, when it knows it) and takes those watches at once.
export type WatchFilter = (watch: RunWatch) => boolean;

let collecting = false;
let rerunFilters: Array<WatchFilter> = [];

const collectMatching = async (deps: RunWatchDeps, filter: WatchFilter): Promise<number> => {
  let delivered = 0;
  await purgeStaleWatches();
  for (const watch of await pendingWatches()) {
    if (!filter(watch)) continue;
    lastCollectedAt.set(watch.id, Date.now());
    try {
      if (await collectWatch(deps, watch)) delivered += 1;
    } catch (error) {
      warnOnce(watch.id, error instanceof Error ? error.message : String(error));
    }
  }
  return delivered;
};

export const collectRunWatches = async (
  deps: RunWatchDeps,
  filter: WatchFilter = () => true,
): Promise<number> => {
  if (collecting) {
    rerunFilters.push(filter);
    return 0;
  }
  collecting = true;
  let delivered = 0;
  try {
    delivered = await collectMatching(deps, filter);
    while (rerunFilters.length > 0) {
      const queued = rerunFilters;
      rerunFilters = [];
      delivered += await collectMatching(deps, (watch) => queued.some((one) => one(watch)));
    }
  } catch (error) {
    console.error('Collecting run watches failed', error);
  } finally {
    collecting = false;
  }
  return delivered;
};

let startedDeps: RunWatchDeps | null = null;

// A delivery about a workflow run of a project (the run's id, and the branch it ran on): collects
// that project's watches that could be waiting on it, now.
export const collectWatchesOfRunSoon = (run: {
  projectId: number;
  runId: number | null;
  branch: string | null;
}): void => {
  if (startedDeps === null) return;
  collectRunWatches(
    startedDeps,
    (watch) =>
      watch.projectId === run.projectId &&
      (watch.target.kind === 'run'
        ? run.runId === null || watch.target.runId === run.runId
        : run.branch === null || watch.target.branch === run.branch),
  ).catch((error: unknown) => {
    console.error('Collecting run watches failed', error);
  });
};

export const startRunWatchCollection = (deps: RunWatchDeps): void => {
  startedDeps = deps;
  const pass = (): void => {
    collectRunWatches(deps, dueForBackup).catch((error: unknown) => {
      console.error('Collecting run watches failed', error);
    });
  };
  pass();
  setInterval(pass, COLLECT_INTERVAL_MS).unref();
};
