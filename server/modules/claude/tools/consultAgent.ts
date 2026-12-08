import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { attachmentIdsField } from './attachmentIds';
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
  "Asks an agent your seat has a consult line with (your session's org notes list them with their agentIds) a question, as a read-only consultant. It runs in your project when that agent is attached to it (by hand, or through the org group its seat is in); otherwise, or when you have no project, in an empty scratch folder removed when it finishes, with no project files. Either way it has Read, Grep and Glob only: it changes no files, runs no commands and starts no agents.",
  "New question: agentId and text. Follow-up: sessionId of a consultant you asked (any other session: 'No such session') and text instead; it remembers what you asked it before. A consultant that lacks something tells you what: answer with a follow-up.",
].join('\n\n');

const inputSchema = {
  agentId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'The agent to consult, from your org notes (new question); one your seat has no consult line with is refused, naming those you may consult',
    ),
  sessionId: z
    .string()
    .optional()
    .describe(
      'The sessionId this tool answered when you asked that consultant, for a follow-up (instead of agentId)',
    ),
  text: z.string().min(1).max(100_000).describe('The question'),
  attachmentIds: attachmentIdsField(),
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
