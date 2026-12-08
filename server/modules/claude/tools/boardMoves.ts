import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  blockedByValues,
  taskStatuses,
  VERIFY_FAIL_LIMIT,
  verdicts,
} from '../../../../shared/validation/Board';
import { CLAIM_EVIDENCE_MAX } from '../../../../shared/validation/ClaimEvidence';
import type { TaskView } from '../../../../shared/validation/Board';
import { escapePromptText } from '../../notes/promptText';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import { OWNER_ASK, OWNER_MARKDOWN, OWNER_MARKDOWN_FIELD } from '../../../../shared/ownerText';

/*
 * accept_task, move_task, report_understanding and submit_verdict: an agent's work on a task board
 * card. Whether a
 * move is allowed is the board's (board/permission.ts), read on every call; a refusal says why and
 * shows the card as it is. accept_task answers with the worker's grounding (board/execution.ts
 * groundingOf); a finishing move_task carries the claims (board/moves.ts checkedClaims);
 * report_understanding logs the worker's restatement and unclear points (board/execution.ts
 * recordUnderstanding); move_task with escalate hands a card up the chain (board/verify.ts
 * escalateTask); submit_verdict is a verifier session's verdict (board/verify.ts submitVerdict).
 * The first three are granted by attaching each to the agent (shared/validation/Claude.ts
 * attachedHubTools); submit_verdict by the agent's verifierLens (org/reach.ts grantedHubTools).
 */

export const ACCEPT_TASK_DESCRIPTION = `Start a queued task board card assigned to you: it moves to inProgress and your session holds it. The result is your grounding, so you need not go looking: the card (title, notes, done criteria, links), the intent of its plan word for word with the intent of any parent plan it carries, which of its cited paths changed since the card was filed (the citations are trusted: re-read only those listed as changed), and for a spike its prediction, time box and fallback. When the citations cannot be checked (the card has no filing commit or project, the hub has no readable checkout, git failed) the result says so in one line and the accept stands. Refused when the card is not assigned to you (a board admin gets no exception: it reassigns the card to the agent that will accept it), not queued, already accepted, or a card it waits on has not reached the dependency gate; and while its plan, or a plan its plan carries, awaits the owner's approval (a plan a planning session commits is approved already, by the owner's approval of its draft, so only a plan held on an approval card before that change is held, and no answer to that card releases it now: do nothing on the card) or was rejected by the owner (its cards are cancelled and never start). read_board shows which plans await approval. Right after it, call report_understanding if you have it; nothing refuses you for skipping it. Before your task ends, set the card to needsReview, blocked or done with move_task.`;

// Added to every refused accept: the worker must not do work the board did not hand it.
const STOP_AFTER_REFUSAL =
  "Stop: don't do this card's work. Report this refusal to whoever dispatched you.";

// Added to a successful accept: the worker's next steps on the board. The report_understanding step
// is named only to an agent that holds the tool.
const afterAccept = (reports: boolean): string =>
  [
    'Next:',
    ...(reports
      ? [
          'call report_understanding first, with a one-line restatement of the card and the points you could not settle (an empty list if none); it returns at once, so keep working on your best reading and never wait for an answer. Then',
        ]
      : []),
    'break the card into steps with update_task addSteps (each step a piece of work to do, not a decision or a finding; those go in the card notes), tick each as soon as it is done with update_task tickSteps, and end with move_task to needsReview or done (or blocked with a reason); a card with no steps cannot finish without noSteps and a reason, a card with unticked steps cannot finish unless each one is ticked or named in skippedSteps with a reason, and a card with done criteria cannot finish without claims, one { criterion, evidence } for each. Set a status before you end.',
  ].join(' ');

export const MOVE_TASK_DESCRIPTION = `Move a task board card to another status. You may move your own card out of inProgress to needsReview, blocked or done (done only from inProgress, needsReview or inReview; to drop work use cancelled), and a blocked card you blocked yourself back to inProgress; a card blocked on patrick leaves blocked only by the owner; a lead may move the cards of the agents it leads; a status you hold a grant on may be moved out of. A board admin (an agent the owner made so) gets no move power from that. Starting a queued card is accept_task, never this. Any move into inProgress is refused while a card it waits on is below the dependency gate. No card of a plan that awaits the owner's approval, or that they rejected, or of a plan below such a plan, moves into inProgress, needsReview, inReview or done, by anyone (read_board shows a plan's approval; the refusal names the approval card); moves among backlog, queued, parked, blocked and cancelled are unaffected. A move to blocked needs a reason and a blockedBy: "lead" by default, "patrick" only for a call no plan or fact can settle. blockedBy "patrick" asks him for an approve-or-reject decision, so the reason must be a proposal that Approve alone completes: "Order the quiet case fan, $34", not "which fan?". Blocked reason: ${OWNER_MARKDOWN} ${OWNER_ASK} He answers Approve, or Reject with a note, and you are woken with it. Optional reason is kept in the card history. Moving your card from inProgress to needsReview or done needs at least one step on it, or noSteps with the reason it needs none, and is refused while any step is unticked: the refusal lists each open stepId with its text. Tick the steps you finished with update_task tickSteps, or pass skippedSteps, one { stepId, reason } for each step you will not do; a skip is refused when the stepId is not on the card, is already ticked, or has an empty reason. Each skip reason is written into the card history, and the skipped step stays unticked. A step is a piece of work to do; decisions, logs and findings belong in the card notes, not in steps. A lead moving a card on from needsReview, and the owner, are not held to this. When the card has done criteria (an exit test, shown by the accept result and read_task), that move also needs claims: one { criterion, evidence } for each criterion, and it is refused without them. The claims are kept on the card, where the board and a later verifier read them; on a spike card they are your findings, one per exit question, kept beside its prediction. A lead moving a card on from needsReview passes none. When the card has verifier lenses and the org or its plan allows verifiers with those lenses, that finishing move lands in needsReview whatever status you asked for, and the hub starts one verifier session per matching verifier, each checking your claims against their evidence; you are not woken for it. All pass: the hub moves the card to done. Any fail: the hub moves it to blocked, blockedBy lead, with every verifier's findings, for your leader to decide. For a leader: a card blocked on you after verification can be sent back to the worker (move it to queued for the worker to accept again, or to inProgress and message the worker), fixed by you and moved to done (a lead may move a card blocked on it straight to done), or accepted by moving it to done. After ${VERIFY_FAIL_LIMIT} failed verifications it can no longer be sent back to the worker (a move from blocked to queued or inProgress is refused): fix it yourself if you know how, otherwise escalate it with escalate: true and a reason. Don't experiment or trial-and-error your way to a fix. Escalating needs you to lead the card's assignee and the card to be blocked on its lead; it assigns the card to you and wakes your own lead (the session that dispatched you, when its agent leads you) to decide the same way, or, when you have no such lead, blocks it on patrick, so the reason must then be a proposal he can approve or reject. With escalate, to must be blocked.`;

export const REPORT_UNDERSTANDING_DESCRIPTION =
  "Tell your lead how you understood the card you just accepted and what you could not settle. It writes a one-line restatement and your unclear points into the card's history, where the leader reads them on the board, and, when there are unclear points, messages the session that dispatched you with the list (a session the owner started has no dispatcher, and the history line is then all there is). It returns at once: keep working on your best reading and do not wait, since any answer reaches you later as a message. Call it right after accept_task. Refused when the card is not assigned to you or is not inProgress. It changes no status and nothing refuses you for skipping it; it cannot change the card, which update_task does.";

const acceptInput = { id: z.number().int().positive().describe('The card number') };

const reportInput = {
  id: z.number().int().positive().describe('The card number'),
  restatement: z
    .string()
    .min(1)
    .max(2000)
    .describe(
      'One line: the card in your own words, what you will deliver and how you will know it is done',
    ),
  unclear: z
    .array(z.string().min(1).max(2000))
    .max(20)
    .describe(
      'The points you could not settle, one per entry, each a question your lead could answer. Required: an empty list says nothing was unclear and messages nobody',
    ),
};

const moveInput = {
  id: z.number().int().positive().describe('The card number'),
  to: z.enum(taskStatuses).describe('The status to move it to'),
  reason: z
    .string()
    .min(1)
    .optional()
    .describe(
      `Why. Required when moving to blocked, optional otherwise (left out, the card history records no reason). For blocked: ${OWNER_MARKDOWN_FIELD}; for blockedBy patrick, lead with the proposal that Approve completes`,
    ),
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
  skippedSteps: z
    .array(
      z.object({
        stepId: z
          .number()
          .int()
          .positive()
          .describe('The step, as update_task and the refusal show it'),
        reason: z
          .string()
          .min(1)
          .max(2000)
          .describe('Why this step will not be done; 1 to 2000 characters'),
      }),
    )
    .max(200)
    .optional()
    .describe(
      'Only for finishing a card (a move from inProgress to needsReview or done) that still has unticked steps: one entry for each step you will not do, with the reason, which is written into the card history. The step stays unticked. Left out or empty: every unticked step must be ticked first, or the finish is refused. Refused for a stepId that is not on the card, is already ticked, or has an empty reason',
    ),
  escalate: z
    .boolean()
    .optional()
    .describe(
      `Only for a lead with a card blocked on it (for example after its verifiers failed it): true hands the card to your own lead, or to patrick when you have none, instead of moving it; to must be blocked and reason is required. After ${VERIFY_FAIL_LIMIT} failed verifications, escalate when you cannot fix it yourself. Left out or false: a plain move`,
    ),
  claims: z
    .array(
      z.object({
        criterion: z
          .string()
          .min(1)
          .max(2000)
          .describe('The done criterion, as the card gives it (on a spike, the exit question)'),
        evidence: z
          .string()
          .min(1)
          .max(CLAIM_EVIDENCE_MAX)
          .describe(
            `Where the proof lives: a test name, a file:line, a command and its output, a log path (on a spike, your finding); 1 to ${CLAIM_EVIDENCE_MAX} characters`,
          ),
      }),
    )
    .max(100)
    .optional()
    .describe(
      'Only for finishing a card that has done criteria (an exit test), a move from inProgress to needsReview or done: one entry per criterion. Left out or empty, such a finish is refused. Replaces the claims of an earlier finish. Ignored on a card with no exit test and on any other move',
    ),
};

const movedText = (task: TaskView, verb: string): string =>
  `Card #${task.id} ${verb}: now ${task.status}, version ${task.version}.`;

export const acceptTaskTool = (
  ops: HubOps,
  reports: boolean,
): ReturnType<typeof tool<typeof acceptInput>> =>
  tool('accept_task', ACCEPT_TASK_DESCRIPTION, acceptInput, async ({ id }) => {
    try {
      const { task, grounding } = await ops.taskAccept(id);
      return toolText(`${movedText(task, 'accepted')}\n\n${grounding}\n\n${afterAccept(reports)}`);
    } catch (error) {
      return failure('Accept refused', error, STOP_AFTER_REFUSAL);
    }
  });

export const moveTaskTool = (ops: HubOps): ReturnType<typeof tool<typeof moveInput>> =>
  tool('move_task', MOVE_TASK_DESCRIPTION, moveInput, async ({ escalate, ...request }) => {
    try {
      if (escalate !== true) return toolText(movedText(await ops.taskMove(request), 'moved'));
      if (request.to !== 'blocked' || request.reason === undefined) {
        return toolText('Escalation refused: escalate needs to: blocked and a reason.', true);
      }
      const { task, to } = await ops.taskEscalate({ id: request.id, reason: request.reason });
      const where =
        to === 'lead'
          ? 'It is now assigned to you, blocked on your lead, who is woken to decide.'
          : 'You have no lead above you, so it now waits on patrick to approve or reject; you are woken with his answer.';
      return toolText(`${movedText(task, 'escalated')} ${where}`);
    } catch (error) {
      return failure('Escalation refused', error);
    }
  });

export const SUBMIT_VERDICT_DESCRIPTION =
  "Give your verdict on the card the hub launched you to verify, once. verdict pass when every claim holds, fail when any does not; findings lists what you found, one per entry (for a fail, what is wrong and where; may be empty for a pass). Only the verifier session the hub launched for that card may call it, and only once: from any other session, or a second time, it is refused. It returns at once. When every verifier of the card has answered, the hub moves the card: to done when all passed, otherwise to blocked for the worker's leader with every verifier's findings. If the card's leader already moved it, your verdict is kept and moves nothing. It cannot change the card or its claims: you only judge them.";

const verdictInput = {
  taskId: z
    .number()
    .int()
    .positive()
    .describe('The card you were launched to verify, as your first message names it'),
  verdict: z.enum(verdicts).describe('pass: every claim holds; fail: at least one does not'),
  findings: z
    .array(z.string().min(1).max(2000))
    .max(20)
    .describe(
      'What you found, one entry each; required, and may be empty for a pass. For a fail, say what is wrong and where, so the leader can act on it',
    ),
};

export const submitVerdictTool = (ops: HubOps): ReturnType<typeof tool<typeof verdictInput>> =>
  tool('submit_verdict', SUBMIT_VERDICT_DESCRIPTION, verdictInput, async (request) => {
    try {
      const { task, outcome } = await ops.taskVerdict(request);
      const said = {
        done: 'Every verifier passed it, so the hub moved it to done.',
        blocked: "The round is settled: the card went to blocked for the worker's leader.",
        waiting: 'Other verifiers have not answered yet; the hub moves the card once they have.',
        stale:
          'The card was moved before every verdict was in, so your verdict is kept and moves nothing.',
      }[outcome];
      return toolText(`Verdict recorded on card #${task.id}. ${said} You are done: end your turn.`);
    } catch (error) {
      return failure('Verdict refused', error);
    }
  });

export const reportUnderstandingTool = (ops: HubOps): ReturnType<typeof tool<typeof reportInput>> =>
  tool('report_understanding', REPORT_UNDERSTANDING_DESCRIPTION, reportInput, async (request) => {
    try {
      const { id, title, told } = await ops.taskUnderstanding(request);
      const logged = `Logged on card #${id} "${escapePromptText(title)}".`;
      const went = {
        'nobody needed': 'Nothing was unclear, so nobody was messaged.',
        dispatcher: 'The session that dispatched you has the list.',
        'no dispatcher':
          'No session dispatched you, so no one was messaged; the owner reads the history line.',
        'not delivered':
          'The session that dispatched you could not take the message; the history line stands.',
      }[told];
      return toolText(`${logged} ${went} Keep working: do not wait for an answer.`);
    } catch (error) {
      return failure('Report refused', error);
    }
  });
