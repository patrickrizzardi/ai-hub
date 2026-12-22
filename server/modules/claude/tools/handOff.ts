import { tool } from '@anthropic-ai/claude-agent-sdk';
import * as v from 'valibot';
import { z } from 'zod';
import { issuesText } from '../../validation/issueText';
import { HandoffSchema } from '../../sessions/replacementHandoff';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * hand_off: the calling session hands everything it owns to a fresh successor and its step ends
 * (sessions/hubHandOff.ts over sessions/handOff.ts). Every agent has it (shared/validation/Claude.ts
 * alwaysOnHubTools). The three fields are the ones a replacement dispatch's handoff takes
 * (replacementHandoff.ts HandoffSchema), checked here the same way, each refusal naming its field.
 */

export const HAND_OFF_DESCRIPTION = [
  "Hands your work to a fresh session of you and ends this step. It answers with the successor's session id, and the hub then stops your step: call it last and write nothing after it. Call it only at a safe point: the step you are on is finished, no edit is half-made, no command or job of yours is still running, and every job's result is recorded where a fresh session can find it (committed, in an artifact or on the card).",
  'What moves to the successor: your git worktree (the same folder and branch, uncommitted changes and untracked and ignored files kept), the agents you dispatched (they now report to the successor, and nothing running is stopped), the questions other agents asked you with ask_agent that are still open (the successor answers them), your watches, the board cards you hold (accepted, inProgress), and your live stepper walkthrough. The successor is the same agent in the same project and mode, in the same place in the org chart, under the same dispatcher. It does not move: the processes you started (background, nohup and setsid ones too, which end with this run) and your /tmp and HOME, so a job still running is lost and starts again from zero.',
  "Before the conversation, the successor's first message holds the brief your dispatcher gave you when it started you, word for word and labelled as the dispatcher's words, or one line saying no original brief is recorded when the owner started you or you were started before briefs were kept. It is the first brief your chain was started with, and each session's conversation appears once, so both stay the same through any number of hand-offs.",
  'Refused, and nothing is handed off, when: a handoff field is missing, empty or too long; this session was already handed off (the refusal names the successor), is retired or is a consult session; its agent no longer exists; it is inside a wait_for_agents (the reports it waits for would be owed to a session that no longer waits, so end the wait first); or it is already being handed off. If the successor was made but its first run failed to start, the refusal says so and names the successor: the hand-off stands, this step still ends, and a message to the successor starts it.',
].join('\n\n');

// The three fields a replacement dispatch (dispatch_agent handoff) takes too; what each holds, and
// their limits, are said once in the agents block (toolGroups/agentsBlock.ts).
export const handoffFieldSchemas = {
  state: z.string().optional().describe('Where the work stands'),
  remaining: z.string().optional().describe('The work left to do'),
  traps: z.string().optional().describe('The pitfalls already hit or known'),
};

const inputSchema = handoffFieldSchemas;

export const handOffTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('hand_off', HAND_OFF_DESCRIPTION, inputSchema, async ({ state, remaining, traps }) => {
    const checked = v.safeParse(HandoffSchema, { state, remaining, traps });
    if (!checked.success) {
      return toolText(`Hand-off refused: ${issuesText(checked.issues)}`, true);
    }
    try {
      const { sessionId } = await ops.handOff(checked.output);
      return toolText(
        `Handed off to session ${sessionId}. The hub now stops this step: end it now and write nothing more.`,
      );
    } catch (error) {
      return failure('Hand-off refused', error);
    }
  });
