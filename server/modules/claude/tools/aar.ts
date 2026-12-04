import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * read_aar_pack and submit_aar: a plan's after action review (board/aar.ts). The hub wakes the
 * plan's leader with the pack and questions when the plan's last card is done or cancelled;
 * read_aar_pack returns them again any time, and submit_aar stores the answer on the plan. Granted by
 * attaching each to the agent (shared/validation/Claude.ts attachedHubTools).
 */

const PURPOSE =
  'The review exists so the owner can learn why some plans execute better than others.';

export const READ_AAR_PACK_DESCRIPTION = `Read the after action review pack of a plan: its records as plain text, one line each with its source label in square brackets, such as [card #12 event 3] or [card #12 claim 2]. The pack holds the plan's intent word for word with its measures, and for each card its title, exit test, claims, the verifiers' verdicts and findings, failed verification counts, escalations, blocks with their reasons, what the worker left unclear, a spike's prediction next to its findings, time-box hits, and the status history with timestamps and the time spent in each status. ${PURPOSE} A plan with a verifier fail, an escalation, a block or a time-box hit is troubled and gets the four Army questions (what was supposed to happen, what happened, why there was a difference as causes, what to sustain and improve); any other plan is clean and gets one (what went right, and why). The answer lists the questions with the pack. The hub already sends them to the plan's leader once, when the plan's last card is done or cancelled; this tool returns them again any time, even for a plan still running (then the pack is the plan so far). Only the plan's leader, the agent whose planning session made the plan, or an agent leading that leader (its delegate lines reach it) may read it; anyone else is refused, and so is a plan no planning session made. It changes nothing. To answer, call submit_aar.`;

export const SUBMIT_AAR_DESCRIPTION = `Submit the after action review of a finished plan, once all its cards are done or cancelled. ${PURPOSE} Read the pack and questions first (the hub sent them to you when the plan finished; read_aar_pack returns them again). Fill answers by the plan's kind. Troubled plan: supposed (what was supposed to happen), happened (what happened), causes (at least one: cause, quote, source), sustain (zero or more: item, quote, source) and improve (zero or more texts). Clean plan: wentRight (at least one: what, why, quote, source). Every cause, sustain item and wentRight entry must carry a quote copied exactly from the pack, at least 8 characters, and source, the label of the line it came from, such as [card #12 event 3]; the hub compiles the pack again, refuses a quote that is not in it or not under that label, and says which one failed, so no cause is invented. Answers at once with the stored review, which the plan's page then shows. Refused for anyone but the plan's leader or an agent leading it, for a plan with open cards, for the wrong kind of answers (troubled fields on a clean plan), and when the plan has its review already; it cannot be edited. Afterwards record 0 to 3 lessons with record_lesson (fromPlanId is this plan), each tied to a cause or sustain item you quoted; zero is fine when the run went as planned or its own tests caught what went wrong. If the run also showed a change the hub's own code needs (a missing tool or feature, a bug, a tool description that misled you), and you have suggest_hub_change, file it with that tool as well: it goes to the owner as a hub suggestion, not onto this plan. Changes to how agents are set up (tool access, definitions, roles, rules, runbooks) are not hub suggestions: they are lessons. This tool changes nothing else: record_lesson stores lessons, suggest_hub_change stores suggestions, and the owner reads the review on the plan.`;

const planId = z
  .number()
  .int()
  .positive()
  .describe('The plan number (read_board lists the plans with their ids)');

const grounded = {
  quote: z
    .string()
    .describe(
      'Text copied exactly from the pack, 8 to 2000 characters, from the line named by source',
    ),
  source: z
    .string()
    .describe(
      'The label of the pack line the quote is from, in square brackets, such as [card #12 event 3]',
    ),
};

const text = z.string().describe('1 to 4000 characters');

const answersShape = z
  .object({
    supposed: text.optional().describe('Troubled plan: what was supposed to happen'),
    happened: text.optional().describe('Troubled plan: what happened'),
    causes: z
      .array(z.object({ cause: text, ...grounded }))
      .optional()
      .describe('Troubled plan: why there was a difference, 1 to 10 causes, each quoted'),
    sustain: z
      .array(z.object({ item: text, ...grounded }))
      .optional()
      .describe(
        'Troubled plan: what to sustain, up to 10 items, each quoted; an empty list for none',
      ),
    improve: z
      .array(text)
      .optional()
      .describe('Troubled plan: what to improve, up to 10 items; an empty list for none'),
    wentRight: z
      .array(z.object({ what: text, why: text, ...grounded }))
      .optional()
      .describe('Clean plan: what went right and why, 1 to 10 entries, each quoted'),
  })
  .describe("The answers for the plan's kind; the other kind's fields are refused");

const readInput = { planId };
const submitInput = { planId, answers: answersShape };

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
        `After action review of plan ${id} stored as ${stored.kind}. Now record 0 to 3 lessons with record_lesson (fromPlanId ${id}), each tied to a cause or sustain item you quoted; zero is fine. If the run showed a change the hub's own code needs (not an agent, rule or runbook change), and you have suggest_hub_change, file it with that tool.`,
      );
    } catch (error) {
      return failure('After action review refused', error);
    }
  });
