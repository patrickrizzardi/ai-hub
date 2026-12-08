import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { attachmentIdsField, passingAttachmentsText } from './attachmentIds';
import { failure, toolText } from './contract';
import { createdHeldText } from './pauseAgent';
import type { ConsultRequest, HubOps } from './contract';

/*
 * consult_agent: ask an agent the caller's seat has a consult line with a question, as a read-only
 * consultant, or ask a consultant the caller asked before a follow-up (sessions/hubOps.ts). Like
 * dispatch_agent it answers as soon as the question is handed over, with the session id and
 * nothing else; the answer comes back the way a dispatched agent's result does, through
 * wait_for_agents or as a hub message when the consultant finishes (sessions/reports.ts).
 *
 * `attachmentIds` passes images and files of the caller's own session on with the question, for a new
 * consultant and for a follow-up (images/pass.ts, sessions/hubOps.ts). The consultant is read-only and
 * may have no project, so they reach it as the blocks of its turn, as an owner's upload does.
 *
 * Not marked read-only, for the same reason as dispatch_agent: each call starts or feeds a run.
 */

export const CONSULT_AGENT_DESCRIPTION = [
  "Ask a question of an agent your seat has a consult line with (your session's org notes list them with their agentIds). It runs as a read-only consultant in your project when that agent is attached to it (by hand, or through the org group its seat is in). When it is not attached, or you have no project, it runs with no project files at all, in an empty scratch folder that is removed when it finishes. Either way it has Read, Grep and Glob and nothing else, so it changes no files, runs no commands and starts no agents. The call answers at once with the consultant's session id, and is refused when the hub's limit on running agents or the agent's own cap is reached. Its answer reaches you like a dispatched agent's result: get it with wait_for_agents, or carry on and the hub sends it to you in a message marked <hub-message> when the consultant finishes. While you are held (pause_agent or stop_agent, or the owner's Pause, Stop, Pause all or Stop all), a new consultant is created held: it does not answer until every hold on it is released, and the call's answer says which holds hold it and what releases each (resume_agent for a lead's hold, the owner's Resume, or Resume all).",
  "New question: give agentId and text. Follow-up: give the consultant's sessionId and text instead; it remembers what you asked it before. The text must hold everything the consultant needs to answer: it never sees your conversation. A consultant with no project files has only your text, so put in it the file contents, facts and context the question depends on; if it still lacks something it tells you what, and you answer by sending a follow-up to its sessionId with the missing detail.",
  `${passingAttachmentsText('the consultant', 'no consultant is started, nothing is sent and nothing is copied')} It works for a new question and for a follow-up by sessionId, and is how a consultant with no project files gets a file or image to read: it has Read, Grep and Glob only, so it reads the attachment as the blocks of its turn, not as a file it could open.`,
].join('\n\n');

const inputSchema = {
  agentId: z.number().int().positive().optional().describe('The agent to consult (new question)'),
  sessionId: z
    .string()
    .optional()
    .describe('A consultant you asked before, for a follow-up (instead of agentId)'),
  text: z.string().min(1).max(100_000).describe('The question'),
  attachmentIds: attachmentIdsField('with the question'),
};

type Input = { [K in keyof typeof inputSchema]: z.infer<(typeof inputSchema)[K]> };

// The one request the input describes, or why it describes none.
const requestOf = ({ agentId, sessionId, text, attachmentIds }: Input): ConsultRequest | string => {
  if (agentId !== undefined && sessionId !== undefined) {
    return 'give either agentId (a new consultant) or sessionId (one you asked before), not both.';
  }
  const passed = attachmentIds === undefined || attachmentIds.length === 0 ? {} : { attachmentIds };
  if (agentId !== undefined) return { agentId, text, ...passed };
  if (sessionId !== undefined) return { sessionId, text, ...passed };
  return 'give agentId to ask a new consultant, or sessionId to ask one you asked before.';
};

export const consultAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('consult_agent', CONSULT_AGENT_DESCRIPTION, inputSchema, async (input) => {
    const request = requestOf(input);
    if (typeof request === 'string') return toolText(`Consult refused: ${request}`, true);
    try {
      const { sessionId, held } = await ops.consult(request);
      return toolText(`sessionId: ${sessionId}${held === null ? '' : createdHeldText(held)}`);
    } catch (error) {
      return failure('Consult refused', error);
    }
  });
