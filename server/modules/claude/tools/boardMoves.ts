import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { BACKBRIEF_CAPS } from '../../../../shared/validation/Backbrief';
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

const C = BACKBRIEF_CAPS;

export const ACCEPT_TASK_DESCRIPTION = `Start a queued task board card assigned to you, giving your backbrief: confirmation (the task and the end state it reaches, in your own words; up to ${C.confirmation} characters), backbrief (how you will do the work; up to ${C.backbrief} characters) and ambiguities (what is unclear or could be read two ways, up to ${C.ambiguities} items of up to ${C.ambiguity} characters each; required, an empty list when nothing is). The hub stores the backbrief on the card (read_task shows it) and in its history. It answers at once. Usually the card moves to inProgress and your session holds it. It waits for your leader instead when the delegate line from your leader to you asks for a back brief, the card is high-risk, or your ambiguity list is not empty: the card goes to blocked on your leader (on patrick when no agent leads you), with the hub's copy of your backbrief as its reason, and from your next tool call until your leader approves only Read, Grep, Glob, read_task and accept_task run, and you cannot change the card. Your leader is the agent that dispatched you when it leads you, else your nearest lead, else the owner. You are woken with the answer: approved, the card is yours in inProgress and your tools run again, with any note your leader wrote (answers to your ambiguities); rejected, the card is back in queued with the reason, and you accept it again with a new backbrief that answers it; or the card cancelled. After a rejection or a cancel your tools run again, except in a session dispatched for a card on a line that asks for a back brief, which runs only those five until an accept of yours is approved or goes through without waiting. Your own moves cannot answer it. One wait at a time: while a backbrief of yours waits, accepting any other card is refused, and the refusal names the card that waits. Refused when the card is not yours, not queued, already accepted or waiting on your leader, or a card it waits on has not reached the dependency gate. Before your task ends, set a card you hold to needsReview, blocked or done with move_task.`;

// Added to every refused accept: the worker must not do work the board did not hand it.
const STOP_AFTER_REFUSAL =
  "Stop: don't do this card's work. Report this refusal to whoever dispatched you.";

// Added to a successful accept: the worker's next steps on the board.
const AFTER_ACCEPT =
  'Next: break the card into steps with update_task addSteps, tick them as you go, and end with move_task to needsReview or done (or blocked with a reason); a card with no steps cannot finish without noSteps and a reason. Set a status before you end. If the card has acceptance checks, read_task shows them: the hub runs them when you move it to done, and only passing them finishes it.';

export const MOVE_TASK_DESCRIPTION =
  'Move a task board card to another status. You may move your own card out of inProgress to needsReview, blocked or done (done only from inProgress, needsReview or inReview; to drop work use cancelled), and a blocked card you blocked yourself back to inProgress; a card blocked on patrick leaves blocked only by the owner; a lead may move the cards of the agents it leads; a card waiting on a lead\'s answer to its worker\'s backbrief (read_task shows it) leaves blocked only by a lead of its assignee or the owner, where a move to inProgress approves it (the card becomes the worker\'s, and your reason reaches the worker), a move to cancelled cancels it, and any other move rejects it, needs a reason and sends the card to queued whatever status it names; a status you hold a grant on may be moved out of. Starting a queued card is accept_task, never this. Any move into inProgress is refused while a card it waits on is below the dependency gate. A move to blocked needs a reason and a blockedBy: "lead" by default, "patrick" only for a call no plan or fact can settle. blockedBy "patrick" asks him for an approve-or-reject decision, so the reason must be a proposal that Approve alone completes: "Order the quiet case fan, $34", not "which fan?". He answers Approve, or Reject with a note, and you are woken with it. Optional reason is kept in the card history. Moving your card from inProgress to needsReview or done needs at least one step on it, or noSteps with the reason it needs none. A card with acceptance checks (read_task lists them) never reaches done by this move, whoever makes it: the card goes to needsReview and the hub runs its command checks against a frozen copy of the project\'s files as they are at that moment (committed and uncommitted, ignored files left out, the project\'s own node_modules copied in; no git history, so a check that runs git fails; no network, read-only), so finish every edit before the move: nothing you change afterwards reaches the run. When they finish the hub moves it to done if every one passed; to blocked on patrick if a human look or high risk needs his approval (his approval makes it done); or back to inProgress, handed to the session that finished it, which is told what failed, if a check failed or a lead changed the checks or the project while they ran. A move to done while its checks are running is refused.';

const acceptInput = {
  id: z.number().int().positive().describe('The card number'),
  confirmation: z
    .string()
    .min(1)
    .max(C.confirmation)
    .describe(
      `The task and the end state it reaches, in your own words (up to ${C.confirmation} characters)`,
    ),
  backbrief: z
    .string()
    .min(1)
    .max(C.backbrief)
    .describe(`How you will do the work (up to ${C.backbrief} characters)`),
  ambiguities: z
    .array(z.string().min(1).max(C.ambiguity))
    .max(C.ambiguities)
    .describe(
      `What is unclear or could be read two ways, one item each (up to ${C.ambiguities}, each up to ${C.ambiguity} characters). Required: an empty list when nothing is; a non-empty list makes the accept wait for your leader's answer`,
    ),
};

// Added to an accept that waits for the leader's answer to the backbrief.
const AFTER_WAITING =
  "Your backbrief waits for your leader's answer, and the card is blocked on them until it comes. Until then only Read, Grep, Glob, read_task and accept_task run. Stop: don't start this card's work, and end your turn. You are woken with the answer: approved, the card is yours in inProgress; rejected, it is back in queued and you accept it again with a new backbrief.";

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
  tool('accept_task', ACCEPT_TASK_DESCRIPTION, acceptInput, async ({ id, ...brief }) => {
    try {
      const accepted = await ops.taskAccept(id, brief);
      return toolText(
        accepted.status === 'blocked'
          ? `${movedText(accepted, 'waits for your leader')}\n${AFTER_WAITING}`
          : `${movedText(accepted, 'accepted')}\n${AFTER_ACCEPT}`,
      );
    } catch (error) {
      return failure('Accept refused', error, STOP_AFTER_REFUSAL);
    }
  });

// Added when a move to done started the card's acceptance checks instead.
const CHECKS_STARTED =
  'Its acceptance checks are running: the hub moves the card when they finish. If one fails, the card comes back to you in inProgress with what failed.';

export const moveTaskTool = (ops: HubOps): ReturnType<typeof tool<typeof moveInput>> =>
  tool('move_task', MOVE_TASK_DESCRIPTION, moveInput, async (request) => {
    try {
      const moved = await ops.taskMove(request);
      const started = request.to === 'done' && moved.latestRun?.status === 'running';
      return toolText(
        started ? `${movedText(moved, 'moved')}\n${CHECKS_STARTED}` : movedText(moved, 'moved'),
      );
    } catch (error) {
      return failure('Move refused', error);
    }
  });
