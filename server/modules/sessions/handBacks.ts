import { Op, literal } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import TaskEvent from '../../database/models/TaskEvent';
import TaskVerification from '../../database/models/TaskVerification';
import Worktree from '../../database/models/Worktree';
import { liveWorktreeStatuses } from '../../../shared/validation/Worktree';
import { isBusy, heldCount } from './turns';
import { keyedQueue } from './keyedQueue';
import { takeOverWorktree } from './worktreeHandoff';

export const sessionIsIdle = (sessionId: string): boolean =>
  !isBusy(sessionId) && heldCount(sessionId) === 0;

const HELD_BY_SETTLED_VERIFIER = literal(`(
  SELECT tv."sessionId" FROM "taskVerifications" tv
   WHERE tv."worktreeBranch" IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM "taskVerifications" other
        WHERE other."taskId" = tv."taskId" AND other."round" = tv."round" AND other."verdict" IS NULL))`);

const workerOf = async (userId: number, taskId: number): Promise<string | null> => {
  const finish = await TaskEvent.findOne({
    attributes: ['actorSessionId'],
    where: { userId, taskId, toStatus: 'needsReview' },
    order: [['id', 'DESC']],
  });
  return finish?.actorSessionId ?? null;
};

const announcedBlocks = new Map<number, number>();

const announceBlock = (
  held: Worktree,
  holder: string,
  workerSessionId: string,
  blocker: Worktree,
): void => {
  if (announcedBlocks.get(held.id) === blocker.id) return;
  announcedBlocks.set(held.id, blocker.id);
  console.warn(
    `Worktree ${held.id} (${held.branch}) stays with verifier session ${holder}: its worker session ${workerSessionId} already holds worktree ${blocker.id} (${blocker.branch}). It is handed back once that worktree is gone.`,
  );
};

const handBack = async (worktree: Worktree, verification: TaskVerification): Promise<void> => {
  const holder = worktree.sessionId;
  if (holder === null || !sessionIsIdle(holder)) return;
  const waiting = await TaskVerification.count({
    where: { taskId: verification.taskId, verdict: { [Op.is]: null } },
  });
  if (waiting > 0) return;
  const workerSessionId = await workerOf(verification.userId, verification.taskId);
  if (workerSessionId === null) return;
  const worker = await Session.findOne({
    attributes: ['id'],
    where: { id: workerSessionId, userId: verification.userId },
  });
  if (worker === null) return;
  const workerWorktree = await Worktree.findOne({
    where: {
      userId: verification.userId,
      sessionId: workerSessionId,
      status: { [Op.in]: [...liveWorktreeStatuses] },
    },
  });
  if (workerWorktree !== null) {
    announceBlock(worktree, holder, workerSessionId, workerWorktree);
    return;
  }
  announcedBlocks.delete(worktree.id);
  const { publish } = await sequelize.transaction(async (transaction) =>
    takeOverWorktree(
      { userId: worktree.userId, sessionId: workerSessionId, projectId: worktree.projectId },
      holder,
      { transaction },
    ),
  );
  publish();
};

const worktreeMoves = keyedQueue<'verifierWorktrees'>();

export const movingVerifierWorktrees = async <T>(move: () => Promise<T>): Promise<T> =>
  worktreeMoves.run('verifierWorktrees', move);

const drainOnce = async (): Promise<void> => movingVerifierWorktrees(drainHeld);

const drainHeld = async (): Promise<void> => {
  const held = await Worktree.findAll({
    where: {
      kind: 'agent',
      status: { [Op.in]: [...liveWorktreeStatuses] },
      sessionId: { [Op.in]: HELD_BY_SETTLED_VERIFIER },
    },
  });
  if (held.length === 0) return;
  const verifications = await TaskVerification.findAll({
    where: { sessionId: held.map((worktree) => worktree.sessionId ?? '') },
  });
  await Promise.all(
    held.map(async (worktree) => {
      const verification = verifications.find(
        (row) => row.sessionId === worktree.sessionId && row.worktreeBranch === worktree.branch,
      );
      if (verification === undefined) return;
      await handBack(worktree, verification).catch((error: unknown) => {
        console.error(
          `Handing the worktree on ${worktree.branch} back to the worker failed`,
          error,
        );
      });
    }),
  );
};

let draining: Promise<void> = Promise.resolve();

export const drainHandBacks = async (): Promise<void> => {
  draining = draining.then(drainOnce);
  return draining;
};
