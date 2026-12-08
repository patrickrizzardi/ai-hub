import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { AAR_QUOTE_MIN } from '../../../../shared/validation/Aar';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * read_aar_pack and submit_aar: a plan's after action review (board/aar.ts). The hub wakes the
 * plan's leader with the pack and questions when the plan's last card is done or cancelled;
 * read_aar_pack returns them again any time, and submit_aar stores the answer on the plan. Granted by
 * attaching each to the agent (shared/validation/Claude.ts attachedHubTools).
 */

export const READ_AAR_PACK_DESCRIPTION = `Read-only: the after action review pack of a plan, its records as plain text, one line each starting with its source label in square brackets, such as [card #12 event 3] or [card #12 claim 2]. It holds the plan's intent word for word with its measures, and per card the exit test, claims, verifier verdicts and findings, escalations, blocks with reasons, a spike's prediction beside its findings, and the status history with time in each status. A plan with a verifier fail, an escalation, a block or a time-box hit is troubled and gets four questions (what was supposed to happen, what happened, why it differed, what to sustain and improve); any other plan is clean and gets one (what went right, and why). The answer lists the questions with the pack, and the stored review once there is one. It works for a plan still running, and then the pack is the plan so far. To answer, call submit_aar.`;

export const SUBMIT_AAR_DESCRIPTION = `Submit the after action review of a plan whose cards are all done or cancelled; it is stored on the plan once and cannot be edited. Read the pack and questions first (read_aar_pack). Fill answers by the kind of plan the questions name. Troubled plan: supposed, happened, causes, sustain, improve. Clean plan: wentRight. Every cause, sustain item and wentRight entry carries a quote copied exactly from one line of the pack and source, that line's label; the hub compiles the pack again, refuses a quote that is not under that label, and says which one failed. Also refused: a plan with open cards, answers holding the other kind's fields, and a plan that has its review already. Afterwards record lessons with record_lesson (fromPlanId is this plan).`;

const planId = (what: string): z.ZodNumber =>
  z.number().int().positive().describe(`The plan ${what} (id from read_board)`);

const grounded = {
  quote: z
    .string()
    .min(AAR_QUOTE_MIN)
    .max(2000)
    .describe('Text copied exactly from the pack line named by source'),
  source: z
    .string()
    .describe('The label of that line, in square brackets, such as [card #12 event 3]'),
};

const text = z.string().min(1).max(4000);

const answersShape = z
  .object({
    supposed: text.optional().describe('Troubled plan: what was supposed to happen'),
    happened: text.optional().describe('Troubled plan: what happened'),
    causes: z
      .array(z.object({ cause: text, ...grounded }))
      .min(1)
      .max(10)
      .optional()
      .describe('Troubled plan: why there was a difference, each quoted'),
    sustain: z
      .array(z.object({ item: text, ...grounded }))
      .max(10)
      .optional()
      .describe('Troubled plan: what to sustain, each quoted; an empty list for none'),
    improve: z
      .array(text)
      .max(10)
      .optional()
      .describe('Troubled plan: what to improve; an empty list for none'),
    wentRight: z
      .array(z.object({ what: text, why: text, ...grounded }))
      .min(1)
      .max(10)
      .optional()
      .describe('Clean plan: what went right and why, each quoted'),
  })
  .describe("The answers for the plan's kind");

const readInput = { planId: planId('to read') };
const submitInput = { planId: planId('to review'), answers: answersShape };

export const readAarPackTool = (ops: HubOps): ReturnType<typeof tool<typeof readInput>> =>
  tool('read_aar_pack', READ_AAR_PACK_DESCRIPTION, readInput, async ({ planId: id }) => {
    try {
      return toolText(await ops.aarRead(id));
    } catch (error) {
      return failure('After action review refused', error);
    }
  });

export const submitAarTool = (ops: HubOps): ReturnType<typeof tool<typeof submitInput>> =>
  tool('submit_aar', SUBMIT_AAR_DESCRIPTION, submitInput, async ({ planId: id, answers }) => {
    try {
      const stored = await ops.aarSubmit({ planId: id, answers });
      return toolText(
        `After action review of plan ${id} stored as ${stored.kind}. Record lessons with record_lesson (fromPlanId ${id}), each tied to a cause or sustain item you quoted.`,
      );
    } catch (error) {
      return failure('After action review refused', error);
    }
  });
