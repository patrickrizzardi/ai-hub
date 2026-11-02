import type { BlockedBy, TaskStatus, TaskView } from '../../../shared/validation/Board';
import { hubSettings } from '../settings/hubSettings';
import { BoardError } from './errors';
import { assertMoveAllowed } from './permission';
import type { MoveActor } from './permission';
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

/*
 * The move engine: one status change of one card, by one actor. REST's POST /tasks/:id/move calls
 * it as the owner, and the hub tools of slice 2 call it as an agent with its session.
 *
 * In one transaction it locks the card, refuses a stale `version` (409 with the current card;
 * `version` is optional so an agent, which reads the latest row inside the lock, may omit it),
 * asks assertMoveAllowed (permission.ts) whether the actor may make the move, refuses a move to the
 * status the card is in and, for queued to inProgress, one while a dependency is not at the gate
 * (hubSettings.taskDependencyGate), then moves the card, bumps its version, writes its history
 * line and applies the side effects (write.ts applySideEffects). Every card it changed is
 * published as a rowUpdated after the commit.
 */

export interface MoveRequest {
  to: TaskStatus;
  version?: number | undefined;
  // required for blocked; the history line's note for any other move
  reason?: string | undefined;
  // for a move to blocked; defaults to 'lead'
  blockedBy?: BlockedBy | undefined;
}

export const moveTask = async (
  userId: number,
  actor: MoveActor,
  taskId: number,
  request: MoveRequest,
): Promise<TaskView> => {
  const { taskDependencyGate: gate } = await hubSettings();
  return inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, taskId);
    await assertVersion(write, task, request.version);
    assertMoveAllowed(actor, task, request.to);
    const from = task.status;
    if (request.to === from) {
      throw await taskConflict(write, task, `The card is already ${from}`);
    }
    const reason = request.reason?.trim() ?? '';
    if (request.to === 'blocked' && reason === '') {
      throw new BoardError('A blocked card needs a reason', 'invalid');
    }
    if (from === 'queued' && request.to === 'inProgress') {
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
      ...defined({ blockedBy: request.blockedBy }),
    });
    await applySideEffects(write, task, from, gate);
    return viewOfTask(userId, task, write.transaction);
  });
};
