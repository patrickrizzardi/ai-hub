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
import { failure, signalOf, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import type { OwnerAskOutcome } from './ownerQuestionOps';
import { OWNER_ASK, OWNER_MARKDOWN, OWNER_MARKDOWN_FIELD } from '../../../../shared/ownerText';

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
    `Ask the owner a question in this session's chat and wait for the answer, when you cannot go on well without their decision. The question shows in the chat as a card under what you just wrote; the owner answers there and the call returns their answer as its text. Only for an agent the owner talks to directly: in a session another agent dispatched, consulted or holds, or a verifier session, it is refused, and you ask the agent that dispatched you with ask_agent instead. It is also refused once the owner has unticked it on your Tools tab. One question at a time: a second call while one is open is refused. Options must be unique ignoring case, one line each, and not empty. Question: ${OWNER_MARKDOWN} ${OWNER_ASK} An option is one line, where inline markdown such as bold or code works and block markdown does not.`,
    `Three kinds. choice: the owner picks exactly one option. multi: the owner picks one or more. open: no options; the owner types the answer. A choice or multi question takes ${QUESTION_OPTIONS_MIN} to ${QUESTION_OPTIONS_MAX} options. The hub always adds "${OTHER_OPTION}" after them, with a box for the owner's own words, so never offer ${OTHER_OPTION} yourself (an option named ${OTHER_OPTION}, in any case, is refused) and never more than ${QUESTION_OPTIONS_MAX}. In multi, the owner may tick ${OTHER_OPTION} beside your options.`,
    `The answer names each option picked by its number and its words, one per line ("- option 2 of 3: ..."). When the owner chose ${OTHER_OPTION}, a line "- ${OTHER_OPTION}: ..." says so, and their words follow at the very end, after the line "The owner’s words for ${OTHER_OPTION}:". An open question's answer is "The owner answered:" and their words.`,
    `It waits at most ${durationText(waitMs)}. With no answer by then the question closes, the owner can no longer answer it, and the call says so: carry on with your best judgement and say in your closing reply what you assumed, or ask again. If your run ends while it waits (you are stopped or interrupted), the question closes the same way. It cannot show images (share_image does) or ask another agent (ask_agent, consult_agent).`,
  ].join('\n\n');

const inputSchema = {
  kind: z
    .enum(questionKinds)
    .describe(
      'choice: the owner picks exactly one option. multi: one or more. open: the owner types the answer, and options are left out',
    ),
  question: z
    .string()
    .min(1)
    .max(QUESTION_TEXT_MAX)
    .describe(
      `The question, 1 to ${QUESTION_TEXT_MAX} characters, with what the owner needs to answer it. ${OWNER_MARKDOWN_FIELD}`,
    ),
  options: z
    .array(z.string().min(1).max(QUESTION_OPTION_MAX))
    .max(QUESTION_OPTIONS_MAX)
    .optional()
    .describe(
      `For choice and multi: ${QUESTION_OPTIONS_MIN} to ${QUESTION_OPTIONS_MAX} options, each one line of 1 to ${QUESTION_OPTION_MAX} characters, unique ignoring case. Each is a clear phrase naming the choice with nothing lost, structured as one line where inline markdown such as bold or code works, and ordered as shown with the recommended one first. Never "${OTHER_OPTION}": the hub adds it. Leave it out for open`,
    ),
};

const unansweredText = (
  outcome: Extract<OwnerAskOutcome, { state: 'expired' | 'ended' }>,
): string =>
  outcome.state === 'expired'
    ? `No answer: the owner did not answer within ${durationText(outcome.waitedMs)}. The question is closed and can no longer be answered. Carry on with your best judgement and say in your closing reply what you assumed, or ask again.`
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
        return resultOf(await ops.askOwner(input, signalOf(extra)));
      } catch (error) {
        return failure('Question refused', error);
      }
    },
  );
