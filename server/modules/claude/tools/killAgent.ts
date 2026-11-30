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
  "Kill an agent you dispatched or consulted, outright, and every agent below it, at any depth: the ones it dispatched, the ones those dispatched, and so on. Each one's current run is cancelled: running commands are killed, messages it has not read yet are dropped (those waiting behind a hold you set included), and none of them reports to the agent above it, so nothing below is woken by a result from a session killed under it. A hold you set on them with pause_agent or stop_agent ends with the kill; a hold the owner set (his Pause, Stop, Pause all or Stop all) stands, and the messages waiting behind it still wait. Use it when the work is no longer wanted at all. To keep what waits and carry on later, use stop_agent (interrupts now, then holds) or pause_agent (lets the running tool call finish, then holds, losing nothing); to change its direction instead, send a new message with dispatch_agent and interrupt. A command killed part-way can leave half-finished changes. It waits for the runs to end, up to the hub's wait limit, and answers with how the agent ended and its closing reply (with the hub's note on its context size when that is large, as wait_for_agents gives it), then lists the sessions below it that it killed; if the agent's own run has not ended by then it says so, and its result reaches you as a <hub-message>. An agent not running is left as it is (its holds you set still end), but the agents below it that are running are still killed. The sessions stay: you can send to them again later, and a killed agent that you message does not know why it stopped unless you tell it. A killed agent stays stopped through a hub restart: a restart starts again only the runs it cut itself, never one that ended, a kill included.";

const inputSchema = {
  sessionId: z.string().describe('The session to kill: an agent you dispatched or consulted'),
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
