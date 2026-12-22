import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { durationText } from './agentReportText';
import { attachmentIdsField } from './attachmentIds';
import { failure, signalOf, toolText } from './contract';
import type { AskOutcome, HubOps } from './contract';

/*
 * ask_agent and answer_agent: a dispatched agent asks the agent that dispatched it a question, and
 * that agent answers it (sessions/hubOps.ts, sessions/questions.ts). Questions go up a delegate line
 * only, to the direct dispatcher; work never does.
 *
 * ask_agent blocks until the answer comes, up to the hub's tool timeout (settings.ts), the same cap
 * wait_for_agents keeps to, and then answers that no answer came; it stops nothing. The answer is
 * handed back as the tool's whole text. A dispatcher learns of the question from wait_for_agents,
 * which returns early with it, or from a hub message when it is not waiting.
 */

export const askAgentDescription = (waitMs: number): string =>
  `Asks the agent that dispatched you a question and waits for its answer, returned as the tool's text. Only that agent can be asked, and only while its delegate line to you stands; with no agent above you the call is refused, and so is a second question while one is open. It waits at most ${durationText(waitMs)}; the question is then withdrawn and the call says so. Attachments go in a <hub-message> with the question, even when the agent is in wait_for_agents and reads the question there.`;

const askSchema = {
  text: z.string().min(1).max(100_000).describe('The question'),
  attachmentIds: attachmentIdsField(),
};

const TAKEN_BACK_TEXT =
  'No answer: your owner took you back from the agent that dispatched you, so your question is withdrawn and that agent no longer answers you. Carry on without an answer, or ask your owner.';

const unansweredText = (outcome: Extract<AskOutcome, { state: 'unanswered' }>): string => {
  if (outcome.takenBack) return TAKEN_BACK_TEXT;
  return outcome.delivered
    ? `No answer: the agent that dispatched you had your question and did not answer it within ${durationText(outcome.waitedMs)}. The question is withdrawn. The question can be asked again.`
    : `No answer: your question had not reached the agent that dispatched you after ${durationText(outcome.waitedMs)} (it may be busy in a long step). The question is withdrawn. The question can be asked again.`;
};

export const askAgentTool = (
  ops: HubOps,
  waitMs: number,
): ReturnType<typeof tool<typeof askSchema>> =>
  tool(
    'ask_agent',
    askAgentDescription(waitMs),
    askSchema,
    async ({ text, attachmentIds }, extra) => {
      try {
        const outcome = await ops.ask(text, signalOf(extra), attachmentIds);
        return outcome.state === 'answered'
          ? toolText(outcome.answer)
          : toolText(unansweredText(outcome), true);
      } catch (error) {
        return failure('Ask refused', error);
      }
    },
  );

export const ANSWER_AGENT_DESCRIPTION =
  'Answers a question an agent you dispatched asked you with ask_agent. The asker is blocked until you answer and carries on at once. A question whose asker stopped waiting (its wait ran out or its run ended) is withdrawn, and answering it is refused. Attachments reach the asker in a <hub-message> right after the answer.';

const answerSchema = {
  questionId: z
    .string()
    .describe(
      'The questionId of the question, from wait_for_agents, agent_status or a <hub-message>',
    ),
  text: z.string().min(1).max(100_000).describe('Your answer'),
  attachmentIds: attachmentIdsField(),
};

export const answerAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof answerSchema>> =>
  tool(
    'answer_agent',
    ANSWER_AGENT_DESCRIPTION,
    answerSchema,
    async ({ questionId, text, attachmentIds }) => {
      try {
        await ops.answer(questionId, text, attachmentIds);
        return toolText('Answer delivered; the agent carries on with it.');
      } catch (error) {
        return failure('Answer refused', error);
      }
    },
  );
