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

export const STOP_AGENT_DESCRIPTION = [
  "Stop an agent you dispatched or consulted, and every agent below it at any depth (the agents it dispatched, the ones those dispatched, and so on), the way kill_agent reaches them, and hold them. Each one's running step is interrupted now: a command that is running is killed part-way and may leave half-finished changes, and text the agent was still writing is lost. Unlike kill_agent, nothing else is dropped: what the agent had not read yet, and anything sent to it afterwards (your own messages and the hub's included), waits in order. When it is resumed with resume_agent, the agent is told it was stopped mid-step and to check the state before it carries on. The runs' reports are not sent to the agents above them; the answer is the result.",
  "It waits until each interrupted run has ended, then lists the agent and each agent below it that this call held, as paused. An agent below that carries your hold already is left as it was and not listed. A hold the owner set on an agent is never released by you. A wait_for_agents or wait_for_checks the agent was inside ends at once with the interrupt, so a stop never waits for the agents that wait was on. Use pause_agent to hold with no loss (the running tool call finishes first), kill_agent to end the work; to change an agent's direction instead, send a new message with dispatch_agent and interrupt.",
  'An agent dispatched or consulted by a held agent, while that agent finishes, is created held too and starts when the hold on its dispatcher is released.',
  'Resume with resume_agent on the agent you stopped: it also resumes the agents below it that this hold held.',
].join('\n\n');

const inputSchema = {
  sessionId: z.string().describe('The session to stop: an agent you dispatched or consulted'),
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
