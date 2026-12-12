import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import Session from '../../database/models/Session';
import Task from '../../database/models/Task';
import TaskVerification from '../../database/models/TaskVerification';
import { endedWithoutVerdict } from '../board/verify';
import type { SettledRound } from '../board/verify';
import { onVerificationRound, onVerificationSettled } from '../board/write';
import { holdsEditingTool } from '../../../shared/validation/Claude';
import { HubToolError } from '../claude/tools/contract';
import { seatCapsOf } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { pausedAll } from './allHold';
import { dispatch, hubAttachOf } from './dispatch';
import { liveWorktreeOnBranch } from '../worktrees/store';
import { takeOverWorktree } from './worktreeHandoff';
import { reservePlaces } from './places';
import { isBusy, isPaused, heldCount, onCountsChange, onSettled } from './turns';
import { queuedVerifications, usersWithQueuedVerifications } from './verifierQueue';

/*
 * The sessions side of verification (board/verify.ts). Each round a board write committed is
 * launched here: one fresh session per verifier, under the id written on its row, in the card's
 * project, with the round's framing as its first message, below the card's lead when it has one
 * (board/verify.ts), which gets no report from it: the hub collects the verdict. A verifier whose agent
 * edits files takes over the worktree on the card's branch from the session holding it, and waits while
 * that session has a run going, so fixers work one after another; when the round settles the worktree
 * goes back to the worker's session. A reading-only verifier gets the project's shared folder, mounted
 * read-only (sessions/runOptions.ts).
 *
 * A launch starts when it can take a place under the hub's running-agents limit and the agent's seat
 * cap, as a dispatch does (places.ts). When none is free it waits, never failing the round: its row
 * (verifierQueue.ts) is the queue, tried again when a run opens or closes, every SWEEP_INTERVAL_MS, and
 * once the hub starts, so a restart loses nothing. A launch also waits while Pause all or a hold on its
 * lead stands, and starts after the release; a Kill of the lead (or Kill all) ends it as ending without a
 * verdict, as it does a running verifier. A launch whose card moved on or got a newer round meanwhile
 * ends the same way. Any other failure to start (the agent is not attached to the card's project, no
 * account) also records that verifier as ending without a verdict, with the reason.
 *
 * A verifier session that settles with no verdict in is recorded the same way, once, unless a Pause or
 * Stop cut its run short and it holds a message to carry on from: it is not done, and Resume continues
 * it (a Kill drops that message, so a killed verifier ends the round). A settle of any other session
 * finds no open row and does nothing.
 */

export const SWEEP_INTERVAL_MS = 30_000;

const failed =
  (what: string) =>
  (error: unknown): void => {
    console.error(what, error);
  };

const starting = new Set<string>();

const endLaunch = async (row: TaskVerification, why: string): Promise<void> =>
  endedWithoutVerdict(row.sessionId, why).catch(
    failed(`Recording verifier session ${row.sessionId} as not started failed`),
  );

const cardStillWaitsFor = async (row: TaskVerification): Promise<boolean> => {
  const [task, latest] = await Promise.all([
    Task.findOne({ attributes: ['status'], where: { id: row.taskId, userId: row.userId } }),
    TaskVerification.max<number, TaskVerification>('round', {
      where: { userId: row.userId, taskId: row.taskId },
    }),
  ]);
  return task?.status === 'needsReview' && latest === row.round;
};

type Taking = { kind: 'none' } | { kind: 'wait' } | { kind: 'from'; sessionId: string };

const sessionIsIdle = (sessionId: string): boolean =>
  !isBusy(sessionId) && heldCount(sessionId) === 0;

const worktreeToTake = async (row: TaskVerification, projectId: number | null): Promise<Taking> => {
  if (row.worktreeBranch === null || projectId === null) return { kind: 'none' };
  const agent = await Agent.findOne({
    attributes: ['tools'],
    where: { id: row.agentId, userId: row.userId },
  });
  if (agent === null || !holdsEditingTool(agent.tools)) return { kind: 'none' };
  const held = await liveWorktreeOnBranch(row.userId, projectId, row.worktreeBranch);
  const holder = held?.sessionId ?? null;
  if (holder === null) return { kind: 'none' };
  return sessionIsIdle(holder) ? { kind: 'from', sessionId: holder } : { kind: 'wait' };
};

const startFrom = async (
  row: TaskVerification,
  text: string,
  leadSessionId: string | null,
): Promise<void> => {
  const seat = (await seatCapsOf(row.userId, [row.agentId])).get(row.agentId);
  if (seat === undefined) {
    await endLaunch(row, 'it could not be started: its agent no longer exists');
    return;
  }
  const { maxRunningSessions } = await hubSettings();
  const release = await reservePlaces(row.userId, seat, maxRunningSessions).catch(
    (error: unknown) => {
      if (error instanceof HubToolError) return null;
      throw error;
    },
  );
  if (release === null) return;
  try {
    const task = await Task.findOne({
      attributes: ['projectId'],
      where: { id: row.taskId, userId: row.userId },
    });
    const projectId = task?.projectId ?? null;
    const taking = await worktreeToTake(row, projectId);
    if (taking.kind === 'wait') return;
    await dispatch({
      userId: row.userId,
      agentId: row.agentId,
      projectId,
      newSessionId: row.sessionId,
      ...(leadSessionId === null ? {} : { parentSessionId: leadSessionId }),
      text,
      ...(taking.kind === 'from' ? { takesWorktreeOf: taking.sessionId } : {}),
      attach: hubAttachOf,
    });
  } catch (error) {
    await endLaunch(
      row,
      `it could not be started: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    release();
  }
};

const tryStart = async (row: TaskVerification): Promise<void> => {
  const { launchText: text, leadSessionId } = row;
  if (text === null || starting.has(row.sessionId)) return;
  starting.add(row.sessionId);
  try {
    if (!(await cardStillWaitsFor(row))) {
      await endLaunch(row, 'the card moved on before it could start');
    } else if (!pausedAll(row.userId) && (leadSessionId === null || !isPaused(leadSessionId))) {
      await startFrom(row, text, leadSessionId);
    }
  } catch (error) {
    failed(`Starting verifier session ${row.sessionId} failed`)(error);
  } finally {
    starting.delete(row.sessionId);
  }
};

const startQueuedFor = async (userId: number): Promise<void> => {
  for (const row of await queuedVerifications(userId)) await tryStart(row);
};

const scheduled = new Set<number>();
const tails = new Map<number, Promise<void>>();

const pendingHandBacks = new Map<string, SettledRound>();

const handBack = async (round: SettledRound): Promise<'done' | 'waiting'> => {
  const { workerSessionId } = round;
  if (workerSessionId === null) return 'done';
  const [held, worker] = await Promise.all([
    liveWorktreeOnBranch(round.userId, round.projectId, round.branch),
    Session.findOne({
      attributes: ['id'],
      where: { id: workerSessionId, userId: round.userId },
    }),
  ]);
  const holder = held?.sessionId ?? null;
  if (holder === null || worker === null || !round.verifierSessionIds.includes(holder)) {
    return 'done';
  }
  if (!sessionIsIdle(holder)) return 'waiting';
  const { publish } = await sequelize.transaction(async (transaction) =>
    takeOverWorktree(
      { userId: round.userId, sessionId: workerSessionId, projectId: round.projectId },
      holder,
      { transaction },
    ),
  );
  publish();
  return 'done';
};

const drainOnce = async (): Promise<void> => {
  await Promise.all(
    [...pendingHandBacks].map(async ([key, round]) => {
      try {
        if ((await handBack(round)) === 'done') pendingHandBacks.delete(key);
      } catch (error) {
        pendingHandBacks.delete(key);
        failed(`Handing the worktree on ${round.branch} back to the worker failed`)(error);
      }
    }),
  );
};

let draining: Promise<void> = Promise.resolve();

const drainHandBacks = async (): Promise<void> => {
  draining = draining.then(drainOnce);
  return draining;
};

// One pass over the user's waiting launches, after any pass already under way; requests that come
// while one is waiting to begin join it.
export const requestVerifierStarts = async (userId: number): Promise<void> => {
  const tail = tails.get(userId) ?? Promise.resolve();
  if (scheduled.has(userId)) return tail;
  scheduled.add(userId);
  const pass = tail.then(async () => {
    scheduled.delete(userId);
    await startQueuedFor(userId).catch(
      failed(`Starting the waiting verifiers of user ${userId} failed`),
    );
    await drainHandBacks();
  });
  tails.set(userId, pass);
  return pass;
};

const sweep = async (): Promise<void> => {
  const users = await usersWithQueuedVerifications().catch((error: unknown) => {
    failed('Reading the waiting verifiers failed')(error);
    return [];
  });
  await Promise.all(users.map(async (userId) => requestVerifierStarts(userId)));
};

let watching = false;

// Registered once when the app is built (sessions/boardWake.ts watchTaskBoard).
export const watchVerifiers = (): void => {
  if (watching) return;
  watching = true;
  onVerificationRound((round) => {
    requestVerifierStarts(round.userId).catch(failed('Launching a verifier round failed'));
  });
  onVerificationSettled((round) => {
    pendingHandBacks.set(`${round.projectId}:${round.branch}`, round);
    drainHandBacks().catch(failed('Handing worktrees back to their workers failed'));
  });
  onCountsChange((userId) => {
    requestVerifierStarts(userId).catch(failed('Starting the waiting verifiers failed'));
  });
  setInterval(() => void sweep(), SWEEP_INTERVAL_MS).unref();
  sweep().catch(failed('Starting the waiting verifiers at boot failed'));
  onSettled(async (sessionId) => {
    if (heldCount(sessionId) > 0) return;
    await endedWithoutVerdict(sessionId, null).catch(
      failed(`Recording verifier session ${sessionId} as ending without a verdict failed`),
    );
    await drainHandBacks();
  });
};
