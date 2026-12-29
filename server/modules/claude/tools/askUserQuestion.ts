import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  OTHER_OPTION,
  QUESTION_OPTION_MAX,
  QUESTION_OPTIONS_MAX,
  QUESTION_OPTIONS_MIN,
  QUESTION_TEXT_MAX,
  questionKinds,
} from '../../../../shared/validation/SessionQuestion';
import { QUESTION_META } from '../toolEvents';
import { durationText } from './agentReportText';
import { discussFirstField, discussFirstResult } from './discussFirst';
import { failure, signalOf, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import type { OwnerAskOutcome } from './ownerQuestionOps';
import { OWNER_READS } from '../../../../shared/ownerText';

/*
 * ask_user_question: an agent the owner talks to directly asks the owner a question in its own
 * session's chat, and blocks until the owner answers (sessions/ownerQuestions.ts), the way ask_agent
 * blocks on a dispatcher: up to the hub's tool timeout (settings.ts), and then answers that no
 * answer came. It is attach-granted (shared/validation/Claude.ts attachedHubTools) and never
 * granted along an org line, so a dispatched agent has it only when the owner ticked it on that
 * agent, and even then the hub refuses it in a session another agent started.
 *
 * The result's `_meta` carries the question's id under QUESTION_META, which the model never reads
 * and the session's page places the question's card by (claude/toolEvents.ts).
 */

export const askUserQuestionDescription = (waitMs: number): string =>
  [
    `Asks the owner a question in this session's chat and waits for the answer; it changes nothing else. The question shows as a card under your last message, and the owner's answer is the call's text. Refused in a session another agent dispatched, consulted or holds, in a verifier session, while another question of yours is open, and after you filled discussFirst until the owner replies.`,
    `Kinds: choice (the owner picks one option), multi (one or more), open (the owner types the answer; no options). Choice and multi take ${QUESTION_OPTIONS_MIN} to ${QUESTION_OPTIONS_MAX} options, each one line and unique ignoring case. The hub adds "${OTHER_OPTION}" after them with a box for the owner's own words (in multi, tickable beside your options), so an option named ${OTHER_OPTION}, in any case, is refused.`,
    `The answer lists each picked option by number and words; the owner's typed words come last. An open answer is the owner's words.`,
    `Waits at most ${durationText(waitMs)}. When your run ends during the wait, or the time is up, the question closes, can no longer be answered, and the call says so. It cannot show images (share_image does).`,
  ].join('\n\n');

const inputSchema = {
  discussFirst: discussFirstField(
    'Fill it when you need a talk first: this question is stopped and nothing is asked until the owner replies.',
  ),
  kind: z.enum(questionKinds),
  question: z.string().min(1).max(QUESTION_TEXT_MAX).describe(OWNER_READS),
  options: z
    .array(z.string().min(1).max(QUESTION_OPTION_MAX))
    .max(QUESTION_OPTIONS_MAX)
    .optional()
    .describe(
      'Required for choice and multi, left out for open. Inline markdown such as bold or code works in an option, block markdown does not',
    ),
};

const unansweredText = (
  outcome: Extract<OwnerAskOutcome, { state: 'expired' | 'ended' }>,
): string =>
  outcome.state === 'expired'
    ? `No answer: the owner did not answer within ${durationText(outcome.waitedMs)}. The question is closed and can no longer be answered. The question can be asked again.`
    : `No answer: your run ended after ${durationText(outcome.waitedMs)}, before the owner answered. The question is closed and can no longer be answered.`;

const resultOf = (outcome: OwnerAskOutcome): ToolText => ({
  ...(outcome.state === 'answered'
    ? toolText(outcome.text)
    : toolText(unansweredText(outcome), true)),
  _meta: { [QUESTION_META]: outcome.questionId },
});

export const askUserQuestionTool = (
  ops: HubOps,
  waitMs: number,
): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'ask_user_question',
    askUserQuestionDescription(waitMs),
    inputSchema,
    async (input, extra) => {
      try {
        const { discussFirst, ...question } = input;
        if (typeof discussFirst === 'string') {
          return await discussFirstResult(ops, 'mcp__hub__ask_user_question', discussFirst);
        }
        return resultOf(await ops.askOwner(question, signalOf(extra)));
      } catch (error) {
        return failure('Question refused', error);
      }
    },
  );
