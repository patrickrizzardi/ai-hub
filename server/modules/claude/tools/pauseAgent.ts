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

export const PAUSE_AGENT_DESCRIPTION = [
  "Pause an agent you dispatched or consulted, and every agent below it at any depth (the agents it dispatched, the ones those dispatched, and so on), the way kill_agent reaches them. A tool call an agent is running is not interrupted: when it finishes, the agent's run ends there and it is held, with every tool call it made answered, so nothing is lost. An agent running no tool call is held after its next one, or when its run ends on its own, whichever comes first. A held agent takes no new message until it is resumed: anything sent to it meanwhile, your own messages and the hub's included, waits in order, through a hub restart too, and starts one run when it is resumed. A hub restart cuts the runs going at that moment: an agent that is not held starts again by itself with a note saying so, while a held agent stays held until it is resumed, and its resume then starts one run. Resuming it also tells the agent it was paused and to carry on from where it stopped. To interrupt a running tool call now, use stop_agent; to drop the work, kill_agent. A paused agent runs nothing, so a wait_for_agents on it ends at once when it is the last thing the wait is on (every agent it waits on is paused, stopped, killed or idle), with a line saying nothing is running; its result reaches the waiting lead as a hub message after it is resumed and finishes. If the agent you pause is itself inside wait_for_agents or wait_for_checks, the pause ends that wait at once with a normal answer (what it had so far, and a line saying it ended early because the agent was paused), so the pause does not wait for the limit; the same holds for an agent paused while it is in such a wait by the owner's pause or Pause all.",
  'The answer lists the agent and each agent below it that this call held, as pausing (its tool call or run is still finishing) or paused. An agent below that carries your hold already is left as it was and not listed: it stays held on its own, and resuming the agent you paused does not resume it. A hold the owner set on an agent is never released by you, and an agent the owner holds is held after your pause as well as before.',
  'An agent dispatched or consulted by a held agent, while that agent finishes, is created held too and starts when the hold on its dispatcher is released.',
  'Resume with resume_agent on the agent you paused: it also resumes the agents below it that this pause held.',
].join('\n\n');

export const RESUME_AGENT_DESCRIPTION = [
  'Resume an agent held with pause_agent or stop_agent, by you or by any agent above it, and the agents below it that its hold held (those the call listed, and any created held under it since). The messages that waited for each start one run, in the order they were sent, or go into its current run when it is still finishing the run it was in. An agent held on its own, before or apart from this hold (a lead above you or you held it directly), stays held until resumed with resume_agent on its own id. Resuming an agent that is not held changes nothing to it, but still resumes the agents below it that its own earlier hold held. You can release only agent holds: an agent the owner holds stays held, with its messages waiting, and the answer says so; it starts only when the owner releases it.',
  'The answer lists each agent below that it resumed, with how many messages waited and whether they started a run. A run takes a place under the hub limit on running agents and the seat cap like a dispatch; an agent below with no place free stays held, is listed as having no place, and resuming again tries it again.',
].join('\n\n');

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
  sessionId: z.string().describe('The session'),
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
