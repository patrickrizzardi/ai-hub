import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { reportText } from './agentReportText';
import { failure, signalOf, toolText } from './contract';
import type { HubOps, KillOutcome } from './contract';

/*
 * kill_agent: cancel a dispatched session's current run outright, the same cancel the user's own
 * stop uses (sessions/turns.ts), drop what it had not read, and answer with how it ended. It also kills
 * every session below it, at any depth (sessions/kill.ts), and lists them. The kill's report goes to
 * this call and is not also sent as a hub message. stop_agent and pause_agent are the gentler verbs.
 */

export const KILL_AGENT_DESCRIPTION =
  "Kill an agent you dispatched or consulted outright, with every agent below it, when the work is no longer wanted at all. Each run is cancelled: running commands are killed, and messages the agent has not read yet are dropped, those waiting behind a hold you set included. A hold you set with pause_agent or stop_agent ends with the kill; a hold the owner set stands, and the messages behind it still wait. The call waits for the runs to end, up to the hub's wait limit, then answers with the agent's report and lists the sessions below it that it killed; if the agent's own run has not ended by then it says so, and its result reaches you as a <hub-message>. An agent not running is left as it is (holds you set still end), but running agents below it are still killed. The sessions stay, and a killed agent stays stopped through a hub restart: a message you send it later starts a run that does not know why it stopped unless you tell it.";

const inputSchema = {
  sessionId: z.string().describe('From dispatch_agent or consult_agent'),
};

const belowText = (below: KillOutcome['below']): string => {
  const ended = below.filter((one) => one.ended).map((one) => one.sessionId);
  const pending = below.filter((one) => !one.ended).map((one) => one.sessionId);
  return [
    ended.length === 0 ? '' : `Also killed below it: ${ended.join(', ')}.`,
    pending.length === 0
      ? ''
      : `Kill sent to these below it, not ended yet (check with agent_status): ${pending.join(', ')}.`,
  ]
    .filter((line) => line !== '')
    .join('\n');
};

const ownText = (outcome: KillOutcome): string => {
  if (outcome.state === 'stopped') return reportText(outcome.report);
  if (outcome.state === 'stopping') {
    return `Session ${outcome.sessionId}: the kill was sent, but its run had not ended yet. Check it with agent_status.`;
  }
  return `Session ${outcome.sessionId}: not running, nothing to kill.`;
};

const outcomeText = (outcome: KillOutcome): string =>
  [ownText(outcome), belowText(outcome.below)].filter((part) => part !== '').join('\n');

export const killAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('kill_agent', KILL_AGENT_DESCRIPTION, inputSchema, async ({ sessionId }, extra) => {
    try {
      return toolText(outcomeText(await ops.kill(sessionId, signalOf(extra))));
    } catch (error) {
      return failure('Kill refused', error);
    }
  });
