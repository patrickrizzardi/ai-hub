import { Op } from 'sequelize';
import Run from '../../database/models/Run';
import ScheduledRun from '../../database/models/ScheduledRun';
import type { ScheduledOutcome } from '../../../shared/validation/Scheduler';
import { isPaused } from '../sessions/holdState';
import { isBusy } from '../sessions/turns';
import { failRun } from './finish';
import { readClosingReply } from './outcome';
import { pushJob, pushRun } from './push';
import { treeSessionIds, treeTotals } from './treeTotals';

/*
 * Settles the runs whose dispatch tree has gone quiet. A run is settled once no session of its
 * tree is running, held or paused, and the last run in the tree ended at least SETTLE_GRACE_MS ago
 * (a dispatcher's wake-up on a child's report starts its next run within moments of the child's
 * end, so one sweep of grace keeps the run from settling between the two). A tree cut by a hub
 * restart gets RESTART_GRACE_MS, in which the restart's carry-on starts its sessions again
 * (sessions/restartResume.ts). The state is read from the runs table, the holds and the running
 * turns, so a restart loses nothing.
 *
 * At settlement, once: the outcome and assumptions come from the root session's last run's closing
 * reply (outcome.ts), the tree's figures are written (treeTotals.ts), and every outcome but
 * nothingFound joins the Inbox. A root run that did not finish is `failed`, with why; a reply with
 * no valid OUTCOME line is `unreported`. Spend after settlement (a later message to the session) is
 * not added.
 */

export const SETTLE_GRACE_MS = 30_000;
export const RESTART_GRACE_MS = 5 * 60_000;

const FAILURE_TEXT: Record<string, string> = {
  failed: 'The run failed',
  stopped: 'The run was stopped',
  interrupted: 'The run was interrupted',
  stalled: 'The run stalled and was stopped',
};

interface StartedRun {
  id: number;
  userId: number;
  jobId: number | null;
  sessionId: string;
  startedAt: Date;
}

// The root session's last run and the end of the tree's last run, once the tree is quiet; null
// while it is not (a failure to find the session or its run past the grace is failed here).
const quietTree = async (
  run: StartedRun,
  now: Date,
): Promise<{ rootRun: Run; treeEnd: Date } | null> => {
  const { userId, sessionId } = run;
  const ids = await treeSessionIds(userId, sessionId);
  const sinceStart = now.getTime() - run.startedAt.getTime();
  if (ids.length === 0) {
    if (sinceStart > SETTLE_GRACE_MS) {
      await failRun(run, now, 'The run’s session was never created');
    }
    return null;
  }
  if (ids.some((id) => isBusy(id) || isPaused(id))) return null;
  if ((await Run.count({ where: { sessionId: ids, endedAt: { [Op.is]: null } } })) > 0) return null;
  const rootRun = await Run.findOne({
    where: { sessionId },
    order: [
      ['startedAt', 'DESC'],
      ['id', 'DESC'],
    ],
  });
  if (rootRun === null) {
    if (sinceStart > SETTLE_GRACE_MS) await failRun(run, now, 'The run’s session never ran');
    return null;
  }
  const treeEnd =
    (await Run.max<Date | null, Run>('endedAt', { where: { sessionId: ids } })) ?? now;
  const grace = rootRun.errorKind === 'restart' ? RESTART_GRACE_MS : SETTLE_GRACE_MS;
  return now.getTime() - treeEnd.getTime() < grace ? null : { rootRun, treeEnd };
};

// What the root's last run says of the run: a finished one by its reply, any other as failed.
const closingOf = (
  rootRun: Run,
): { outcome: ScheduledOutcome; assumptions: Array<string>; error: string | null } => {
  if (rootRun.outcome !== 'finished') {
    const fallback = FAILURE_TEXT['failed'] ?? null;
    return {
      outcome: 'failed',
      assumptions: [],
      error: rootRun.error ?? FAILURE_TEXT[rootRun.outcome ?? 'failed'] ?? fallback,
    };
  }
  const read = readClosingReply(rootRun.reply ?? '');
  return { outcome: read.outcome ?? 'unreported', assumptions: read.assumptions, error: null };
};

const settleOne = async (run: StartedRun, now: Date): Promise<void> => {
  const { userId, sessionId } = run;
  const quiet = await quietTree(run, now);
  if (quiet === null) return;
  const { outcome, assumptions, error } = closingOf(quiet.rootRun);
  const totals = (await treeTotals(userId, [sessionId])).get(sessionId);
  const [changed] = await ScheduledRun.update(
    {
      settledAt: quiet.treeEnd,
      outcome,
      assumptions,
      reply: quiet.rootRun.reply ?? '',
      error,
      inboxState: outcome === 'nothingFound' ? null : 'open',
      ...(totals ?? {}),
    },
    { where: { id: run.id, userId, settledAt: { [Op.is]: null } } },
  );
  if (changed === 0) return;
  await pushRun(userId, run.id);
  await pushJob(userId, run.jobId);
};

// One pass over the runs that started and have not settled. Never throws.
export const settleRuns = async (now: Date): Promise<void> => {
  try {
    const open = await ScheduledRun.findAll({
      where: {
        status: 'ran',
        settledAt: { [Op.is]: null },
        startedAt: { [Op.not]: null },
        sessionId: { [Op.not]: null },
      },
      order: [['id', 'ASC']],
    });
    for (const run of open) {
      const { sessionId, startedAt } = run;
      if (sessionId === null || startedAt === null) continue;
      try {
        await settleOne({ ...run.get({ plain: true }), sessionId, startedAt }, now);
      } catch (error) {
        console.error(`Settling scheduled run ${run.id} failed`, error);
      }
    }
  } catch (error) {
    console.error('The scheduled run settle sweep failed', error);
  }
};
