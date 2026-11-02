import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { blockedByValues, taskStatuses } from '../../../../shared/validation/Board';
import type { TaskView } from '../../../../shared/validation/Board';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * accept_task and move_task: an agent's status changes on the task board. Whether a move is
 * allowed is the board's (board/permission.ts), read on every call; a refusal says why and shows
 * the card as it is. Granted by attaching each to the agent (shared/validation/Claude.ts
 * attachedHubTools).
 */

export const ACCEPT_TASK_DESCRIPTION =
  'Start a queued task board card assigned to you: it moves to inProgress and your session holds it. Refused when the card is not yours, not queued, already accepted, or a card it waits on has not reached the dependency gate. Before your task ends, set the card to needsReview, blocked or done with move_task.';

// Added to every refused accept: the worker must not do work the board did not hand it.
const STOP_AFTER_REFUSAL =
  "Stop: don't do this card's work. Report this refusal to whoever dispatched you.";

// Added to a successful accept: the worker's next steps on the board.
const AFTER_ACCEPT =
  'Next: break the card into steps with update_task addSteps, tick them as you go, and end with move_task to needsReview or done (or blocked with a reason); a card with no steps cannot finish without noSteps and a reason. Set a status before you end.';

export const MOVE_TASK_DESCRIPTION =
  'Move a task board card to another status. You may move your own card out of inProgress to needsReview, blocked or done (done only from inProgress, needsReview or inReview; to drop work use cancelled), and a blocked card you blocked yourself back to inProgress; a card blocked on patrick leaves blocked only by the owner; a lead may move the cards of the agents it leads; a status you hold a grant on may be moved out of. Starting a queued card is accept_task, never this. Any move into inProgress is refused while a card it waits on is below the dependency gate. A move to blocked needs a reason and a blockedBy: "lead" by default, "patrick" only for a call no plan or fact can settle. blockedBy "patrick" asks him for an approve-or-reject decision, so the reason must be a proposal that Approve alone completes: "Order the quiet case fan, $34", not "which fan?". He answers Approve, or Reject with a note, and you are woken with it. Optional reason is kept in the card history. Moving your card from inProgress to needsReview or done needs at least one step on it, or noSteps with the reason it needs none.';

const acceptInput = { id: z.number().int().positive().describe('The card number') };

const moveInput = {
  id: z.number().int().positive().describe('The card number'),
  to: z.enum(taskStatuses).describe('The status to move it to'),
  reason: z.string().min(1).optional().describe('Why; required when moving to blocked'),
  blockedBy: z
    .enum(blockedByValues)
    .optional()
    .describe('For a move to blocked: who must unblock it. Default lead'),
  noSteps: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Only for finishing a card that has no steps: why it needs none. Kept as the history note',
    ),
};

const movedText = (task: TaskView, verb: string): string =>
  `Card #${task.id} ${verb}: now ${task.status}, version ${task.version}.`;

export const acceptTaskTool = (ops: HubOps): ReturnType<typeof tool<typeof acceptInput>> =>
  tool('accept_task', ACCEPT_TASK_DESCRIPTION, acceptInput, async ({ id }) => {
    try {
      return toolText(`${movedText(await ops.taskAccept(id), 'accepted')}\n${AFTER_ACCEPT}`);
    } catch (error) {
      return failure('Accept refused', error, STOP_AFTER_REFUSAL);
    }
  });

export const moveTaskTool = (ops: HubOps): ReturnType<typeof tool<typeof moveInput>> =>
  tool('move_task', MOVE_TASK_DESCRIPTION, moveInput, async (request) => {
    try {
      return toolText(movedText(await ops.taskMove(request), 'moved'));
    } catch (error) {
      return failure('Move refused', error);
    }
  });
