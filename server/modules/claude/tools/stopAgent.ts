import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, reportText, signalOf, toolText } from './contract';
import type { HubOps, StopOutcome } from './contract';

/*
 * stop_agent: cancel a dispatched session's current run outright, the same cancel the user's own
 * stop uses (sessions/turns.ts), and answer with how it ended. The stop's report goes to this call
 * and is not also sent as a hub message.
 */

export const STOP_AGENT_DESCRIPTION =
  "Stop an agent's current run outright: its running command is killed and messages it has not read yet are dropped. Use it when the work is no longer wanted at all; to change its direction instead, send a new message with dispatch_agent and interrupt. A command killed part-way can leave half-finished changes. Answers with how the run ended and its closing reply. The session stays: you can send to it again later.";

const inputSchema = {
  sessionId: z.string().describe('The session to stop'),
};

const outcomeText = (outcome: StopOutcome): string => {
  if (outcome.state === 'stopped') return reportText(outcome.report);
  if (outcome.state === 'stopping') {
    return `Session ${outcome.sessionId}: the stop was sent, but its run had not ended yet. Check it with agent_status.`;
  }
  return `Session ${outcome.sessionId}: not running, nothing to stop.`;
};

export const stopAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('stop_agent', STOP_AGENT_DESCRIPTION, inputSchema, async ({ sessionId }, extra) => {
    try {
      return toolText(outcomeText(await ops.stop(sessionId, signalOf(extra))));
    } catch (error) {
      return failure('Stop refused', error);
    }
  });
