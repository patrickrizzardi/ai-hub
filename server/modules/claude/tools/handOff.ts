import { tool } from '@anthropic-ai/claude-agent-sdk';
import * as v from 'valibot';
import { z } from 'zod';
import { issuesText } from '../../library/errors';
import { HANDOFF_FIELD_MAX, HandoffSchema } from '../../sessions/replacementHandoff';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * hand_off: the calling session hands everything it owns to a fresh successor and its step ends
 * (sessions/hubHandOff.ts over sessions/handOff.ts). Every agent has it (shared/validation/Claude.ts
 * alwaysOnHubTools). The three fields are the ones a replacement dispatch's handoff takes
 * (replacementHandoff.ts HandoffSchema), checked here the same way, each refusal naming its field.
 */

export const HAND_OFF_DESCRIPTION = [
  "Hand your work to a fresh session of you and end this step. Use it when the hub asks you to hand off (your context has grown large), or when your context is too full to go on well. It answers with the successor's session id; the hub then stops your current step, so finish what you are doing first, call this last, and write nothing after it.",
  'What moves to the successor: your git worktree (the same folder and branch, uncommitted changes and untracked and ignored files kept), the agents you dispatched (they now report to the successor, and nothing running is stopped), the questions other agents asked you with ask_agent that are still open (the successor answers them), your watches, and the board cards you hold (accepted, inProgress). The successor is the same agent in the same project and mode, in the same place in the org chart, under the same dispatcher. It starts with your handoff as its first message and nothing else from this session: it does not see your conversation, so the three fields must hold what it needs. This session is retired; a message or wait aimed at its id is refused with the successor named.',
  `state is the branch, the head SHA, whether it is pushed, the uncommitted work, and what is verified and what is not; remaining is the work left to do; traps are the pitfalls already hit or known. Each is a non-empty text of up to ${HANDOFF_FIELD_MAX} characters. Leave out what the card, the plan or git already hold.`,
  'Refused, and nothing is handed off, when: a field is missing, empty or over its limit (the refusal names the field, such as traps); this session was already handed off (the refusal names the successor); it is retired; it is a consult session; its agent no longer exists; it is inside a wait_for_agents (the reports it waits for would be owed to a session that no longer waits, so end the wait first); or it is already being handed off. If the successor was made but its first run failed to start, the refusal says so and names the successor: the hand-off stands, this step still ends, and a message to the successor starts it.',
].join('\n\n');

const inputSchema = {
  state: z
    .string()
    .optional()
    .describe(
      `The branch, the head SHA, whether it is pushed, the uncommitted work, and what is verified and what is not. Required, 1 to ${HANDOFF_FIELD_MAX} characters`,
    ),
  remaining: z
    .string()
    .optional()
    .describe(`The work left to do. Required, 1 to ${HANDOFF_FIELD_MAX} characters`),
  traps: z
    .string()
    .optional()
    .describe(`The pitfalls already hit or known. Required, 1 to ${HANDOFF_FIELD_MAX} characters`),
};

export const handOffTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('hand_off', HAND_OFF_DESCRIPTION, inputSchema, async ({ state, remaining, traps }) => {
    const checked = v.safeParse(HandoffSchema, { state, remaining, traps });
    if (!checked.success) {
      return toolText(`Hand-off refused: ${issuesText(new v.ValiError(checked.issues))}`, true);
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
