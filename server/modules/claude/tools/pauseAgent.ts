import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps, PauseOutcome, ResumeOutcome } from './contract';

/*
 * pause_agent and resume_agent: hold a dispatched session after the run it is in, and let it go
 * again (sessions/pause.ts), down the tree the way stop_agent does. They reach exactly the sessions
 * stop_agent reaches, and the sessions below them. Pausing does not stop anything: stop_agent is the
 * way to end work now.
 */

export const PAUSE_AGENT_DESCRIPTION = [
  "Pause an agent you dispatched, and every agent below it at any depth (the agents it dispatched, the ones those dispatched, and so on), the way stop_agent reaches them. Each finishes the run it is in, whose result reaches its dispatcher as usual, and then takes no new message until it is resumed. Anything sent to a paused agent meanwhile, your own messages and the hub's included, waits in order and starts one run when it is resumed. Pausing stops nothing; to end work now, use stop_agent. A paused agent runs nothing, so after its current run's result, waiting on it with wait_for_agents brings back nothing until it is resumed.",
  'The answer lists the agent and each agent below it that this call paused, as pausing (still finishing its run) or paused. An agent below that was already paused is left as it was and not listed: it stays paused on its own, and resuming the agent you paused does not resume it.',
  'An agent dispatched or consulted by a paused agent, while that agent finishes its last run, is created paused too and starts when the pause that holds its dispatcher is resumed.',
  'Resume with resume_agent on the agent you paused: it also resumes the agents below it that this pause held.',
].join('\n\n');

export const RESUME_AGENT_DESCRIPTION = [
  'Resume an agent you paused with pause_agent, and the agents below it that its pause held (those pause_agent listed, and any created paused under it since). The messages that waited for each start one run, in the order they were sent, or go into its current run when it is still finishing the run it was in. An agent that was paused on its own, before or apart from this pause (its owner paused it, or you paused it directly), stays paused; resume it with resume_agent on its own id. Resuming an agent that is not paused changes nothing to it, but still resumes the agents below it that its own earlier pause held.',
  'The answer lists each agent below that it resumed, with how many messages waited and whether they started a run. A run takes a place under the hub limit on running agents and the seat cap like a dispatch; an agent below with no place free stays paused, is listed as having no place, and resuming again tries it again.',
].join('\n\n');

// Added to the answer of a dispatch or consult that created its session paused, because the
// caller is paused (sessions/pause.ts heldByPausedParent).
export const PAUSED_AT_START =
  '\nThis agent was created paused, because you are paused or held by a pause above you: its first message waits and it starts no run until that pause is resumed with resume_agent.';

const inputSchema = {
  sessionId: z.string().describe('The session'),
};

const belowPausedText = (below: PauseOutcome['below']): string =>
  below.length === 0
    ? ''
    : `\nAlso paused, below it:\n${below.map(({ sessionId, pause }) => `- ${sessionId}: ${pause}`).join('\n')}`;

const pauseText = ({ sessionId, pause, already, below }: PauseOutcome): string => {
  const rest = belowPausedText(below);
  if (pause === 'pausing') {
    return already
      ? `Session ${sessionId}: already pausing; it holds after its current run.${rest}`
      : `Session ${sessionId}: pausing. Its current run carries on to its closing reply, which reaches you as usual; after that it takes no new message until you resume it with resume_agent.${rest}`;
  }
  return already
    ? `Session ${sessionId}: already paused, nothing changed.${rest}`
    : `Session ${sessionId}: paused. It is not running, and takes no new message until you resume it with resume_agent; anything sent to it meanwhile waits.${rest}`;
};

const messagesText = (held: number): string => (held === 1 ? '1 message' : `${held} messages`);

const belowResumedText = (below: ResumeOutcome['below']): string =>
  below.length === 0
    ? ''
    : `\nAlso resumed, below it:\n${below
        .map((entry) => {
          if (entry.state === 'noPlace') {
            return `- ${entry.sessionId}: still paused, no place to run its ${messagesText(entry.held)}: ${entry.reason}`;
          }
          if (entry.held === 0) return `- ${entry.sessionId}: resumed; no message was waiting.`;
          return entry.started
            ? `- ${entry.sessionId}: resumed; its ${messagesText(entry.held)} started a new run.`
            : `- ${entry.sessionId}: resumed; its ${messagesText(entry.held)} went into its current run.`;
        })
        .join('\n')}`;

const resumeText = (outcome: ResumeOutcome): string => {
  const rest = belowResumedText(outcome.below);
  if (outcome.state === 'notPaused') {
    return `Session ${outcome.sessionId}: not paused, nothing to resume.${rest}`;
  }
  const { sessionId, held, started } = outcome;
  if (held === 0) return `Session ${sessionId}: resumed; no message was waiting for it.${rest}`;
  const messages = messagesText(held);
  return started
    ? `Session ${sessionId}: resumed; the ${messages} that waited for it started a new run.${rest}`
    : `Session ${sessionId}: resumed; the ${messages} that waited for it went into its current run.${rest}`;
};

export const pauseAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('pause_agent', PAUSE_AGENT_DESCRIPTION, inputSchema, async ({ sessionId }) => {
    try {
      return toolText(pauseText(await ops.pause(sessionId)));
    } catch (error) {
      return failure('Pause refused', error);
    }
  });

export const resumeAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('resume_agent', RESUME_AGENT_DESCRIPTION, inputSchema, async ({ sessionId }) => {
    try {
      return toolText(resumeText(await ops.resume(sessionId)));
    } catch (error) {
      return failure('Resume refused', error);
    }
  });
