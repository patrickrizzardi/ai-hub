import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { durationText } from './agentReportText';
import { attachmentIdsField, passingAttachmentsText } from './attachmentIds';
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
  [
    'Ask the agent that dispatched you a question, when you cannot go on well without its decision or information you cannot find yourself. Only that agent can be asked, and only while its delegate line to you stands; with no agent above you, decide yourself. The call waits for its answer and returns the answer as its text.',
    `It waits at most ${durationText(waitMs)}. With no answer by then the question is withdrawn and the call says so: carry on with your best judgement and say in your closing reply what you assumed. One question at a time.`,
    `${passingAttachmentsText('the agent that dispatched you', 'no question is opened, nothing is sent and nothing is copied')} The agent gets them in a message marked <hub-message> that goes with the question, even when it is in wait_for_agents and reads the question there.`,
  ].join('\n\n');

const askSchema = {
  text: z
    .string()
    .min(1)
    .max(100_000)
    .describe('The question, with what the other agent needs to answer it'),
  attachmentIds: attachmentIdsField('with the question'),
};

const unansweredText = (outcome: Extract<AskOutcome, { state: 'unanswered' }>): string =>
  outcome.delivered
    ? `No answer: the agent that dispatched you had your question and did not answer it within ${durationText(outcome.waitedMs)}. The question is withdrawn. Carry on with your best judgement and say in your closing reply what you assumed, or ask again.`
    : `No answer: your question had not reached the agent that dispatched you after ${durationText(outcome.waitedMs)} (it may be busy in a long step). The question is withdrawn. Carry on with your best judgement and say in your closing reply what you assumed, or ask again.`;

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

export const ANSWER_AGENT_DESCRIPTION = `Answer a question an agent you dispatched asked you. You get the question, with its questionId, from wait_for_agents, agent_status or a message marked <hub-message>. The agent is blocked until you answer, and carries on with your answer as soon as you give it. A question its agent stopped waiting for (its wait ran out or its run ended) is withdrawn, and answering it is refused.\n\n${passingAttachmentsText('the agent that asked', 'the question stays open, nothing is sent and nothing is copied')} The agent gets them in a message marked <hub-message> that arrives right after your answer.`;

const answerSchema = {
  questionId: z.string().describe('The questionId of the question you are answering'),
  text: z.string().min(1).max(100_000).describe('Your answer'),
  attachmentIds: attachmentIdsField('with the answer'),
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
