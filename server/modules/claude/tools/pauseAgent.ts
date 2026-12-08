import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps, PauseOutcome, ResumeOutcome } from './contract';
import type { CreatedHeld } from './pauseOutcome';
import { escapePromptText } from '../../notes/promptText';

/*
 * pause_agent and resume_agent: hold a dispatched session once the tool call it is running has finished,
 * and let it go again (sessions/pause.ts), down the tree the way kill_agent does. They reach exactly
 * the sessions kill_agent reaches, and the sessions below them. Pausing loses nothing: stop_agent
 * interrupts now and kill_agent ends the work.
 */

export const PAUSE_AGENT_DESCRIPTION =
  "Hold an agent, with every agent below it, once the tool call it is running has finished. That call is not interrupted: when it ends, the agent's run ends there with every tool call answered, so nothing is lost; an agent running no tool call is held after its next one, or when its run ends on its own, whichever comes first. Resuming it tells the agent it was paused and to carry on from where it stopped. The answer marks each agent held as pausing (its tool call or run is still finishing) or paused.";

export const RESUME_AGENT_DESCRIPTION =
  'Release the hold that pause_agent or stop_agent put on an agent, and on the agents below it that this hold held (those the call listed, and any created held under it since). The messages that waited for each start one run, in the order sent, or go into its current run if it is still finishing one. An agent held on its own, apart from this hold, stays held until resume_agent is called on its own id. Resuming an agent that is not held changes nothing for it but still resumes the agents below it that its earlier hold held. An agent the owner holds stays held, and the answer says so. The answer lists each agent below that it resumed, how many messages waited and whether they started a run. A run takes a place under the hub limit on running agents and the seat cap, as a dispatch does: with none free for the agent itself the call is refused; an agent below with none free stays held, is listed as having no place, and resuming again tries it again.';

// Added to the answer of a dispatch or consult that created its session held, because the caller is
// held (sessions/pause.ts heldByPausedParent, allHold.ts). Says what releases each hold, since the
// session starts only when none stands.
export const createdHeldText = ({ owner, ownerWide, agent }: CreatedHeld): string => {
  const releases = [
    ...(ownerWide
      ? ["Held by the owner's Pause all or Stop all: the owner's Resume all releases it."]
      : []),
    ...(owner ? ["Held by the owner's Pause or Stop on you: the owner's Resume releases it."] : []),
    ...(agent
      ? [
          "Held by a lead's pause_agent or stop_agent on you or an agent above you: resume_agent on the agent that was held releases it.",
        ]
      : []),
  ];
  return `\nThis agent was created held: its first message waits and it starts no run until every hold on it is released.\n${releases.join('\n')}`;
};

const inputSchema = {
  sessionId: z.string().describe('From dispatch_agent or consult_agent'),
};

export const belowPausedText = (below: PauseOutcome['below']): string =>
  below.length === 0
    ? ''
    : `\nAlso paused, below it:\n${below.map(({ sessionId, pause }) => `- ${sessionId}: ${pause}`).join('\n')}`;

export const pauseText = ({ sessionId, pause, already, below }: PauseOutcome): string => {
  const rest = belowPausedText(below);
  if (pause === 'pausing') {
    return already
      ? `Session ${sessionId}: already pausing; it holds once its running tool call finishes.${rest}`
      : `Session ${sessionId}: pausing. Its running tool call finishes first and nothing is cut; then its run ends there and it takes no new message until you resume it with resume_agent.${rest}`;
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
            return `- ${entry.sessionId}: still paused, no place to run its ${messagesText(entry.held)}: ${escapePromptText(entry.reason)}`;
          }
          if (entry.held === 0) return `- ${entry.sessionId}: resumed; no message was waiting.`;
          return entry.started
            ? `- ${entry.sessionId}: resumed; its ${messagesText(entry.held)} started a new run.`
            : `- ${entry.sessionId}: resumed; its ${messagesText(entry.held)} went into its current run.`;
        })
        .join('\n')}`;

const OWNER_HOLD_NOTE =
  ' The owner holds this session, though: it stays held and its messages keep waiting until he releases it.';

const resumeText = (outcome: ResumeOutcome): string => {
  const rest = belowResumedText(outcome.below);
  if (outcome.state === 'notPaused') {
    return `Session ${outcome.sessionId}: not paused, nothing to resume.${outcome.heldByOwner ? OWNER_HOLD_NOTE : ''}${rest}`;
  }
  const { sessionId, held, started } = outcome;
  if (outcome.heldByOwner) {
    return `Session ${sessionId}: your hold is released.${OWNER_HOLD_NOTE}${rest}`;
  }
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
