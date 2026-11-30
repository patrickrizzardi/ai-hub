import { tool } from '@anthropic-ai/claude-agent-sdk';
import * as v from 'valibot';
import { z } from 'zod';
import { issuesText } from '../../validation/issueText';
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
  "Hand your work to a fresh session of you and end this step. Use it only when your context is too full to finish your task, and only at a safe point: the step you are on is finished, no edit is half-made, no command or job of yours is still running, and every job's result is recorded where a fresh session can find it (committed, in an artifact or on the card). Every process you started ends with this run (background, nohup and setsid ones too) and your /tmp and HOME are removed, so a job still running when you hand off is lost and starts again from zero. The hub's context nudge is guidance, not an order to hand off at once; if you can finish your task, finish it and reply instead. It answers with the successor's session id; the hub then stops your current step, so call this last and write nothing after it.",
  'What moves to the successor: your git worktree (the same folder and branch, uncommitted changes and untracked and ignored files kept), the agents you dispatched (they now report to the successor, and nothing running is stopped), the questions other agents asked you with ask_agent that are still open (the successor answers them), your watches, and the board cards you hold (accepted, inProgress). The successor is the same agent in the same project and mode, in the same place in the org chart, under the same dispatcher. Its first message holds, in this order: the note about the worktree it took over (if any); the brief your dispatcher gave you when it started you, word for word and labelled as the dispatcher’s words, or one line saying no original brief is recorded when the owner started you or you were started before briefs were kept; the conversation of your session (and of the sessions before it in your chain), word for word and in order, labelled by speaker: the messages the owner and your dispatcher sent you and your own text replies; then your handoff. The brief is the first one your chain was started with, and each session’s conversation appears once, so both stay the same through any number of hand-offs. Left out of the conversation: tool calls, tool results, thinking, images, and messages from the hub or from agents you dispatched. So the three fields need not repeat what was said in the conversation; they must hold the rest the successor needs. This session is retired, and only it: the agents it dispatched are not retired, they now report to the successor and keep working (the owner’s Retire, unlike a hand-off, retires everything below the session, and is refused while any of it is running). A message or wait aimed at its id is refused with the successor named. What does not move: the processes you started and your /tmp and HOME, which end with this step.',
  `state is the branch, the head SHA, whether it is pushed, the uncommitted work, what is verified and what is not, and each job you ran, with its result and where its output is, plus every id in full (artifacts, cards, sessions, commits, change requests), never a shortened prefix, and anything waiting on someone else (the owner's approvals, questions to the lead, other agents' work), each with its id and what it waits for; remaining is the work left to do, including any job that has not run to its end, what the task is for and what proves it done, from the brief (the successor gets the conversation word for word, so quote deciding words only where it helps to point at them); traps are the pitfalls already hit or known. Each is a non-empty text of up to ${HANDOFF_FIELD_MAX} characters. Leave out what the card, the plan or git already hold.`,
  'Refused, and nothing is handed off, when: a field is missing, empty or over its limit (the refusal names the field, such as traps); this session was already handed off (the refusal names the successor); it is retired; it is a consult session; its agent no longer exists; it is inside a wait_for_agents (the reports it waits for would be owed to a session that no longer waits, so end the wait first); it is already being handed off; or the conversation cannot be read (the refusal says so). No size limit cuts the conversation. If the successor was made but its first run failed to start, the refusal says so and names the successor: the hand-off stands, this step still ends, and a message to the successor starts it.',
].join('\n\n');

const inputSchema = {
  state: z
    .string()
    .optional()
    .describe(
      `The branch, the head SHA, whether it is pushed, the uncommitted work, what is verified and what is not, and each job you ran, with its result and where its output is. Every id in full (artifacts, cards, sessions, commits, change requests), never a shortened prefix. Anything waiting on someone else (the owner's approvals, questions to the lead, other agents' work), each with its id and what it waits for. Required, 1 to ${HANDOFF_FIELD_MAX} characters`,
    ),
  remaining: z
    .string()
    .optional()
    .describe(
      `The work left to do, including any job that has not run to its end, what the task is for and what proves it done, from the brief. The successor gets the conversation word for word, so quote any owner's or dispatcher's deciding words only where it helps to point at them. Required, 1 to ${HANDOFF_FIELD_MAX} characters`,
    ),
  traps: z
    .string()
    .optional()
    .describe(`The pitfalls already hit or known. Required, 1 to ${HANDOFF_FIELD_MAX} characters`),
};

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
