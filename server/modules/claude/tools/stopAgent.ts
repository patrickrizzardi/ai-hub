import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { reportText } from './agentReportText';
import { failure, signalOf, toolText } from './contract';
import type { HubOps, StopOutcome } from './contract';

/*
 * stop_agent: cancel a dispatched session's current run outright, the same cancel the user's own
 * stop uses (sessions/turns.ts), and answer with how it ended. It also stops every session below it,
 * at any depth (sessions/hubOps.ts createStop), and lists them. The stop's report goes to this call
 * and is not also sent as a hub message.
 */

export const STOP_AGENT_DESCRIPTION =
  "Stop the current run of an agent you dispatched or consulted, outright, and the runs of every agent below it, at any depth: the ones it dispatched, the ones those dispatched, and so on. Their running commands are killed and messages they have not read yet are dropped, and none of them reports to the agent above it, so nothing below is woken by a result from a session stopped under it. Use it when the work is no longer wanted at all; to change its direction instead, send a new message with dispatch_agent and interrupt. A command killed part-way can leave half-finished changes. It waits for the runs to end, up to the hub's wait limit, and answers with how the agent ended and its closing reply (with the hub's note on its context size when that is large, as wait_for_agents gives it), then lists the sessions below it that it stopped; if the agent's own run has not ended by then it says so, and its result reaches you as a <hub-message>. An agent not running is left as it is, but the agents below it that are running are still stopped. The sessions stay: you can send to them again later, and a stopped agent that you message does not know why it stopped unless you tell it.";

const inputSchema = {
  sessionId: z.string().describe('The session to stop'),
};

const belowText = (below: StopOutcome['below']): string => {
  const ended = below.filter((one) => one.ended).map((one) => one.sessionId);
  const pending = below.filter((one) => !one.ended).map((one) => one.sessionId);
  return [
    ended.length === 0 ? '' : `Also stopped below it: ${ended.join(', ')}.`,
    pending.length === 0
      ? ''
      : `Stop sent to these below it, not ended yet (check with agent_status): ${pending.join(', ')}.`,
  ]
    .filter((line) => line !== '')
    .join('\n');
};

const ownText = (outcome: StopOutcome): string => {
  if (outcome.state === 'stopped') return reportText(outcome.report);
  if (outcome.state === 'stopping') {
    return `Session ${outcome.sessionId}: the stop was sent, but its run had not ended yet. Check it with agent_status.`;
  }
  return `Session ${outcome.sessionId}: not running, nothing to stop.`;
};

const outcomeText = (outcome: StopOutcome): string =>
  [ownText(outcome), belowText(outcome.below)].filter((part) => part !== '').join('\n');

export const stopAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('stop_agent', STOP_AGENT_DESCRIPTION, inputSchema, async ({ sessionId }, extra) => {
    try {
      return toolText(outcomeText(await ops.stop(sessionId, signalOf(extra))));
    } catch (error) {
      return failure('Stop refused', error);
    }
  });
