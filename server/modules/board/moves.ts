import type { BlockedBy, TaskStatus, TaskView } from '../../../shared/validation/Board';
import { hubSettings } from '../settings/hubSettings';
import { BoardError } from './errors';
import { assertMoveAllowed } from './permission';
import type { MoveActor, MoveVia } from './permission';
import {
  applySideEffects,
  assertVersion,
  defined,
  inBoardTransaction,
  lockTask,
  setStatus,
  taskConflict,
  unmetDependencies,
} from './write';
import { viewOfTask } from './views';
import { assertSees } from './visibility';

/*
 * The move engine: one status change of one card, by one actor. REST's POST /tasks/:id/move calls
 * it as the owner, and the hub tools (move_task, accept_task) call it as an agent with its session.
 *
 * In one transaction it locks the card, answers "not found" to an agent that does not see the card
 * (visibility.ts), refuses a stale `version` (409 with the current card;
 * `version` is optional so an agent, which reads the latest row inside the lock, may omit it),
 * asks assertMoveAllowed (permission.ts) whether the actor may make the move, refuses a move to the
 * status the card is in and any move into inProgress (an accept, an unblock, the owner's) while a
 * dependency is not at the gate
 * (hubSettings.taskDependencyGate), then moves the card, bumps its version, writes its history
 * line and applies the side effects (write.ts applySideEffects). Every card it changed is
 * published as a rowUpdated after the commit.
 *
 * acceptTask is the one way an agent starts a queued card. Accepting and an assignee's unblocking
 * of its own blocked card record the acting session on the card (acceptedSessionId); leaving
 * inProgress clears it (write.ts setStatus). Two sessions of one agent accepting at once queue on
 * the card's row lock, and the second finds it inProgress and is refused with 409.
 */

export interface MoveRequest {
  to: TaskStatus;
  version?: number | undefined;
  // required for blocked; the history line's note for any other move
  reason?: string | undefined;
  // for a move to blocked; defaults to 'lead'
  blockedBy?: BlockedBy | undefined;
}

const performMove = async (
  userId: number,
  actor: MoveActor,
  taskId: number,
  request: MoveRequest & { via: MoveVia },
): Promise<TaskView> => {
  const { taskDependencyGate: gate } = await hubSettings();
  return inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId);
    if (actor.kind === 'agent') await assertSees(userId, actor.agentId, taskId);
    await assertVersion(write, task, request.version);
    await assertMoveAllowed(write, actor, task, { to: request.to, via: request.via });
    const from = task.status;
    if (request.to === from) {
      throw await taskConflict(write, task, `The card is already ${from}`);
    }
    const reason = request.reason?.trim() ?? '';
    if (request.to === 'blocked' && reason === '') {
      throw new BoardError('A blocked card needs a reason', 'invalid');
    }
    if (request.to === 'inProgress') {
      const unmet = await unmetDependencies(write, task.id, gate);
      if (unmet.length > 0) {
        throw await taskConflict(
          write,
          task,
          `Waiting on ${unmet.map((id) => `#${id}`).join(', ')}, not yet at ${gate}`,
        );
      }
    }
    await setStatus(write, task, {
      to: request.to,
      actor,
      note: reason === '' ? null : reason,
      ...defined({
        blockedBy: request.blockedBy,
        acceptedSessionId:
          actor.kind === 'agent' && task.assignedAgentId === actor.agentId
            ? actor.sessionId
            : undefined,
      }),
    });
    await applySideEffects(write, task, from, gate);
    return viewOfTask(userId, task, write.transaction);
  });
};

export const moveTask = async (
  userId: number,
  actor: MoveActor,
  taskId: number,
  request: MoveRequest,
): Promise<TaskView> => performMove(userId, actor, taskId, { ...request, via: 'move' });

// accept_task: the assigned agent's session starts a queued card.
export const acceptTask = async (
  userId: number,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  taskId: number,
): Promise<TaskView> => performMove(userId, actor, taskId, { to: 'inProgress', via: 'accept' });

export const UNFINISHED_REASON = 'ended without setting a status';

/*
 * The end-of-task gate's move (sessions/boardWake.ts): the hub blocks a card its session ended
 * twice without setting a status on, blockedBy lead. Nothing happens, and null is answered, when
 * the card has meanwhile left inProgress or is held by another session: whoever moved it decided.
 */
export const blockUnfinished = async (
  userId: number,
  taskId: number,
  sessionId: string,
): Promise<TaskView | null> => {
  const { taskDependencyGate: gate } = await hubSettings();
  return inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId);
    if (task.status !== 'inProgress' || task.acceptedSessionId !== sessionId) return null;
    await setStatus(write, task, {
      to: 'blocked',
      actor: { kind: 'hub' },
      note: UNFINISHED_REASON,
      blockedBy: 'lead',
    });
    await applySideEffects(write, task, 'inProgress', gate);
    return viewOfTask(userId, task, write.transaction);
  });
};
