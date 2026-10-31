import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps, PauseOutcome, ResumeOutcome } from './contract';

/*
 * pause_agent and resume_agent: hold a dispatched session after the run it is in, and let it go
 * again (sessions/pause.ts). They reach exactly the sessions stop_agent reaches. Pausing does not
 * stop anything: stop_agent is the way to end work now.
 */

export const PAUSE_AGENT_DESCRIPTION =
  "Pause an agent you dispatched: it finishes the run it is in, whose result reaches you as usual, and then takes no new message until you resume it with resume_agent. Anything sent to it meanwhile, your own messages and the hub's included, waits in order and starts one run when you resume it. Pausing stops nothing; to end its work now, use stop_agent. A paused agent runs nothing, so after its current run's result, waiting on it with wait_for_agents brings back nothing until you resume it.";

export const RESUME_AGENT_DESCRIPTION =
  'Resume an agent you paused with pause_agent. The messages that waited for it start one run, in the order they were sent, or go into its current run when it is still finishing the run it was in. Resuming an agent that is not paused changes nothing.';

const inputSchema = {
  sessionId: z.string().describe('The session'),
};

const pauseText = ({ sessionId, pause, already }: PauseOutcome): string => {
  if (pause === 'pausing') {
    return already
      ? `Session ${sessionId}: already pausing; it holds after its current run.`
      : `Session ${sessionId}: pausing. Its current run carries on to its closing reply, which reaches you as usual; after that it takes no new message until you resume it with resume_agent.`;
  }
  return already
    ? `Session ${sessionId}: already paused, nothing changed.`
    : `Session ${sessionId}: paused. It is not running, and takes no new message until you resume it with resume_agent; anything sent to it meanwhile waits.`;
};

const resumeText = (outcome: ResumeOutcome): string => {
  if (outcome.state === 'notPaused') {
    return `Session ${outcome.sessionId}: not paused, nothing to resume.`;
  }
  const { sessionId, held, started } = outcome;
  if (held === 0) return `Session ${sessionId}: resumed; no message was waiting for it.`;
  const messages = held === 1 ? '1 message' : `${held} messages`;
  return started
    ? `Session ${sessionId}: resumed; the ${messages} that waited for it started a new run.`
    : `Session ${sessionId}: resumed; the ${messages} that waited for it went into its current run.`;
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
