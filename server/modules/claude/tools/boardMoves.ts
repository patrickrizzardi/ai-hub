import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { taskStatuses, VERIFY_FAIL_LIMIT, verdicts } from '../../../../shared/validation/Board';
import { CLAIM_EVIDENCE_MAX } from '../../../../shared/validation/ClaimEvidence';
import type { TaskView } from '../../../../shared/validation/Board';
import { escapePromptText } from '../../notes/promptText';
import { storedBlockedBy, toolBlockedBy } from './boardText';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import { OWNER_ASK, OWNER_READS } from '../../../../shared/ownerText';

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

export const ACCEPT_TASK_DESCRIPTION = `Starts a queued card assigned to you: it moves to inProgress and your session holds it. The answer is your grounding, so you need not go looking: the card (title, notes, done criteria, links), the intent of its plan word for word with that of any parent plan it carries, which cited paths changed since the card was filed (citations are trusted: re-read only those listed as changed), and for a spike its prediction, time box and fallback. When the citations cannot be checked (no filing commit or project, no readable checkout, git failed) the answer says so in one line and the accept stands. Refused when the card is not assigned to you, not queued, or already accepted. Set the card's status with move_task before your task ends: a card still inProgress after your task ends twice is blocked on your lead.`;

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
    'break the card into steps with update_task addSteps, tick each with update_task tickSteps as it is done, and end with move_task to needsReview, done or blocked (with a reason).',
  ].join(' ');

export const MOVE_TASK_DESCRIPTION = `Moves a task board card to another status and answers with the card. You may move your own card out of inProgress to needsReview, blocked or done (done only from inProgress, needsReview or inReview; cancelled drops work), and a card you blocked yourself back to inProgress; a lead may move the cards of the agents it leads; a status you hold a grant on may be moved out of. A queued card is never started here.

Blocked: a move to blocked needs a reason and a blockedBy. "lead" (default) waits on a lead agent. "owner" asks the owner to approve or reject, so the reason must be a proposal Approve alone completes: "Order the quiet case fan, $34", not "which fan?"; you are woken with the answer. A card blocked on the owner leaves blocked only by the owner.

Finishing: a card with done criteria (an exit test, shown by accept_task and read_task) needs claims to move from inProgress to needsReview or done, one for each criterion; they stay on the card for the board and any verifier, and on a spike are your findings, one per exit question. You are not woken for a verifier round.

For a lead: a card blocked on you after verification can be sent back to the worker (move it to queued, or to inProgress and message the worker) or moved to done. After ${VERIFY_FAIL_LIMIT} failed verifications it cannot be sent back (blocked to queued or inProgress is refused): move it to done, or escalate it.`;

export const REPORT_UNDERSTANDING_DESCRIPTION =
  "Logs how you understood the card you just accepted and what you could not settle, and tells the session that dispatched you the unclear points. Call it right after accept_task. It writes a one-line restatement and your unclear points into the card's history, where its leader reads them, and messages the dispatcher when points are unclear (a session the owner started has no dispatcher, and the history line is all there is). It returns at once: keep working on your best reading, since any answer reaches you later as a message. Refused when the card is not assigned to you or is not inProgress. It changes no status or field.";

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
  id: z.number().int().positive().describe('The card number, as read_board lists it'),
  to: z.enum(taskStatuses),
  reason: z
    .string()
    .min(1)
    .optional()
    .describe(
      `Required for blocked; the card history's note on any other move. For a card blocked on the owner: ${OWNER_ASK} ${OWNER_READS}`,
    ),
  blockedBy: z
    .enum(toolBlockedBy)
    .optional()
    .describe('For a move to blocked: who must unblock it. Left out: lead'),
  noSteps: z
    .string()
    .min(1)
    .optional()
    .describe('Why a card with no steps needs none; kept as the history note'),
  skippedSteps: z
    .array(
      z.object({
        stepId: z.number().int().positive().describe('From read_task, or from the refusal'),
        reason: z.string().min(1).max(2000).describe('Why this step will not be done'),
      }),
    )
    .max(200)
    .optional()
    .describe(
      'One entry for each unticked step you will not do; each reason is written into the card history and the step stays unticked. Left out or empty: every unticked step must be ticked first. Refused for a stepId that is not on the card, is already ticked, or has an empty reason',
    ),
  escalate: z
    .boolean()
    .optional()
    .describe(
      'Hands a card blocked on its lead, which you lead, to the lead of the session that dispatched you instead of moving it: the card is assigned to you and that lead is woken; with no such lead it is blocked on the owner. Needs to: blocked and a reason. Left out or false: a plain move',
    ),
  claims: z
    .array(
      z.object({
        criterion: z
          .string()
          .min(1)
          .max(2000)
          .describe('The done criterion as the card gives it (on a spike, the exit question)'),
        evidence: z
          .string()
          .min(1)
          .max(CLAIM_EVIDENCE_MAX)
          .describe(
            'Where the proof lives: a test name, a file:line, a command and its output, a log path (on a spike, your finding)',
          ),
      }),
    )
    .max(100)
    .optional()
    .describe(
      'One entry per criterion. Left out or empty, finishing a card that has done criteria is refused. Replaces the claims of an earlier finish; ignored on a card with no exit test and on any move that is not a finish from inProgress',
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
  tool(
    'move_task',
    MOVE_TASK_DESCRIPTION,
    moveInput,
    async ({ escalate, blockedBy, ...request }) => {
      try {
        if (escalate !== true) {
          const stored = blockedBy === undefined ? {} : { blockedBy: storedBlockedBy(blockedBy) };
          return toolText(movedText(await ops.taskMove({ ...request, ...stored }), 'moved'));
        }
        if (request.to !== 'blocked' || request.reason === undefined) {
          return toolText('Escalation refused: escalate needs to: blocked and a reason.', true);
        }
        const { task, to } = await ops.taskEscalate({ id: request.id, reason: request.reason });
        const where =
          to === 'lead'
            ? 'It is now assigned to you, blocked on your lead, who is woken to decide.'
            : 'You have no lead above you, so it now waits on the owner to approve or reject; you are woken with the answer.';
        return toolText(`${movedText(task, 'escalated')} ${where}`);
      } catch (error) {
        return failure('Escalation refused', error);
      }
    },
  );

export const SUBMIT_VERDICT_DESCRIPTION =
  'Gives your verdict, once, on the card the hub launched you to verify: pass when every claim holds, fail when any does not. Only the verifier session launched for that card may call it; from any other session, or a second time, it is refused. It returns at once. A verdict on a card its leader already moved is kept and moves nothing. It judges the claims; it changes neither the card nor its claims.';

const verdictInput = {
  taskId: z.number().int().positive().describe('The card your first message names'),
  verdict: z.enum(verdicts),
  findings: z
    .array(z.string().min(1).max(2000))
    .max(20)
    .describe(
      'What you found, one per entry; for a fail, what is wrong and where. Empty: nothing to report, allowed for a pass',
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
