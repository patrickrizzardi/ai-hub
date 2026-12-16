import { sendHubMessage } from '../modules/sessions/dispatch';
import { liveEndStored } from '../modules/sessions/handedOff';
import { boundary, capped } from '../modules/sessions/hubGitContext';
import type { Fence } from '../modules/sessions/hubGitContext';
import { ciRunEndMessage } from '../modules/sessions/hubMessage';
import { loadRedactor } from '../modules/secrets/userRedactor';
import { gitTokenOf } from '../modules/worktrees/project';
import { isFinished, readRun } from './runRead';
import { runReport } from './runReport';
import { bindWatchToRun, deleteWatch, pendingWatches, purgeStaleWatches } from './store';
import type { RunWatch } from './store';

const COLLECT_INTERVAL_MS = 30_000;
const GIVE_UP_AFTER_HOURS = 24;
const GIVE_UP_AFTER_MS = GIVE_UP_AFTER_HOURS * 60 * 60 * 1000;

const lastWarning = new Map<number, string>();

const warnOnce = (watchId: number, problem: string): void => {
  if (lastWarning.get(watchId) === problem) return;
  lastWarning.set(watchId, problem);
  console.warn(`Run watch ${watchId} could not be collected yet: ${problem}`);
};

const textForSession = async (
  userId: number,
  build: (fence: Fence) => string | Promise<string>,
): Promise<string> => {
  const redactor = await loadRedactor(userId);
  const { fence, note } = boundary();
  const text = await build(fence);
  const outsideNote = note();
  return capped(redactor.text(outsideNote === null ? text : `${outsideNote}\n${text}`));
};
const deliver = async (watch: RunWatch, text: string): Promise<void> => {
  const liveSession = await liveEndStored(watch.sessionId);
  await sendHubMessage(watch.userId, liveSession, ciRunEndMessage(text), null);
  await deleteWatch(watch.id);
  lastWarning.delete(watch.id);
};

const watchedName = (watch: RunWatch): string =>
  watch.target.kind === 'run'
    ? `run ${watch.target.runId}`
    : `the next run of ${watch.target.workflow} on ${watch.target.branch}`;

const collectWatch = async (watch: RunWatch): Promise<boolean> => {
  const token = await gitTokenOf(watch.userId);
  const lookup = await readRun(token, watch.repositorySlug, watch.target);
  const tooOld = Date.now() - watch.since.getTime() > GIVE_UP_AFTER_MS;
  if (lookup.kind === 'gone') {
    await deliver(
      watch,
      `GitHub no longer has ${watchedName(watch)} in ${watch.repositorySlug} (not found: it may have been deleted), so there is no result.`,
    );
    return true;
  }
  if (lookup.kind === 'notStartedYet') {
    if (tooOld) {
      await deliver(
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
        watch,
        await textForSession(watch.userId, (fence) =>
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
    watch,
    await textForSession(watch.userId, async (fence) =>
      runReport(token, watch.repositorySlug, lookup.run, fence),
    ),
  );
  return true;
};

let collecting = false;
export const collectRunWatches = async (): Promise<number> => {
  if (collecting) return 0;
  collecting = true;
  let delivered = 0;
  try {
    await purgeStaleWatches();
    for (const watch of await pendingWatches()) {
      try {
        if (await collectWatch(watch)) delivered += 1;
      } catch (error) {
        warnOnce(watch.id, error instanceof Error ? error.message : String(error));
      }
    }
  } catch (error) {
    console.error('Collecting run watches failed', error);
  } finally {
    collecting = false;
  }
  return delivered;
};

export const startRunWatchCollection = (): void => {
  const pass = (): void => {
    collectRunWatches().catch((error: unknown) => {
      console.error('Collecting run watches failed', error);
    });
  };
  pass();
  setInterval(pass, COLLECT_INTERVAL_MS).unref();
};
