import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { durationText, failure, toolText } from './contract';
import type { HubOps, StatusEntry } from './contract';

/*
 * agent_status: how sessions the caller dispatched are doing, read without waiting and without
 * consuming any report. With no ids it lists the sessions the caller dispatched itself.
 */

export const AGENT_STATUS_DESCRIPTION =
  'See how agents you dispatched are doing, without waiting: for each session, whether it is running or idle, how long its current work has run, its context size when known, and when it last did something. With no sessionIds it lists the agents you dispatched yourself.';

const inputSchema = {
  sessionIds: z
    .array(z.string())
    .max(50)
    .optional()
    .describe('The sessions to look at; leave out for all the agents you dispatched'),
};

const entryText = (entry: StatusEntry, now: number): string => {
  const ran = entry.runMs === null ? '' : ` for ${durationText(entry.runMs)}`;
  const state = entry.running ? `running${ran}` : 'idle';
  const context =
    entry.contextTokens === null || entry.contextWindow === null
      ? 'context size not known yet'
      : `context ${entry.contextTokens.toLocaleString('en-US')} of ${entry.contextWindow.toLocaleString('en-US')} tokens`;
  const title = entry.title === null ? '' : ` "${entry.title}"`;
  return `Session ${entry.sessionId}${title}: ${state}, ${context}, last active ${durationText(now - entry.lastActivity.getTime())} ago.`;
};

export const agentStatusTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'agent_status',
    AGENT_STATUS_DESCRIPTION,
    inputSchema,
    async ({ sessionIds }) => {
      try {
        const entries = await ops.status(sessionIds);
        if (entries.length === 0) return toolText('You have not dispatched any agents.');
        const now = Date.now();
        return toolText(entries.map((entry) => entryText(entry, now)).join('\n'));
      } catch (error) {
        return failure('Status refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
