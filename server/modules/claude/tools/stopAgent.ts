import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps, PauseOutcome } from './contract';
import { belowPausedText } from './pauseAgent';

/*
 * stop_agent: interrupt a dispatched session's current step now and hold it (sessions/pause.ts), and
 * every session below it, down the tree the way kill_agent does. What waits is kept and delivered in
 * order on resume_agent. kill_agent drops the work; pause_agent interrupts nothing.
 */

export const STOP_AGENT_DESCRIPTION =
  "Interrupt an agent now and hold it, with every agent below it. Each one's running step is interrupted, and text the agent was still writing is lost. Unlike kill_agent, nothing is dropped: what the agent had not read yet, and anything sent to it afterwards, waits in order, and on resume_agent the agent is told it was stopped mid-step and to check the state before it carries on. The call waits until each interrupted run has ended.";

const inputSchema = {
  sessionId: z.string().describe('From dispatch_agent or consult_agent'),
};

const stopText = ({ sessionId, already, below }: PauseOutcome): string => {
  const rest = belowPausedText(below);
  return already
    ? `Session ${sessionId}: already held; it was interrupted if it was running, and nothing else changed.${rest}`
    : `Session ${sessionId}: stopped and held. Its running step was interrupted if it had one; what it had not read, and anything sent to it meanwhile, waits until you resume it with resume_agent.${rest}`;
};

export const stopAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('stop_agent', STOP_AGENT_DESCRIPTION, inputSchema, async ({ sessionId }) => {
    try {
      return toolText(stopText(await ops.stop(sessionId)));
    } catch (error) {
      return failure('Stop refused', error);
    }
  });
