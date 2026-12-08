import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { NOTE_MAX_LENGTH } from '../../../../shared/validation/LibraryChange';
import {
  SSH_ACCESS_MAX_HOURS,
  SSH_ACCESS_MIN_HOURS,
  sshAccessLevels,
} from '../../../../shared/validation/SshAccess';
import { failure, signalOf, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * ssh_access_request: an agent asks the owner for SSH access for itself (the work is
 * sessions/sshAccessRequests.ts). Every agent has it by default; the owner can switch it off per
 * agent, and it is off while the owner's SSH switch is off or the owner has no server. The
 * description and the ssh block (toolGroups/sshBlock.ts, which has the two levels) are everything
 * the calling agent knows about the tool: what it does, every refusal, and when the answer arrives
 * (which differs by where the agent is running).
 */

const minutesText = (waitMs: number): string => {
  const minutes = Math.max(1, Math.round(waitMs / 60_000));
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
};

const describeTool = (waitMs: number): string =>
  `Ask the owner for SSH access for yourself, at the level you name. Nothing is granted until the owner approves. An approved grant lasts as you asked: a number of hours counted from the approval, no time limit, or until one board card or plan is done or cancelled (then it is gone for good, even if the card or plan is reopened). It replaces any SSH access you already have while it lasts; when it ends you are back on the access you had before, if that is still live, and on none otherwise. The tools of the granted level are in your tools from your next turn on, because the hub reads your tools at the start of each turn. Asking again replaces your earlier request that is still waiting: you have one at a time, and a new one cannot add to what was approved. You cannot choose a server, run a command, shorten, end or change any access, or ask for someone else.

Where the answer comes from depends on where you run. If the owner talks to you directly in this session, the request shows in the chat and the call waits up to ${minutesText(waitMs)} for the owner's decision, then answers with it: approved, with when your access ends, or rejected, with the owner's note if they wrote one. If the owner has not decided by then, the call answers that you carry on without the access, the request stays waiting in the owner's Inbox, never expires, and the decision reaches you later as a message from the hub. If another agent started or holds your session, you never wait: the call answers at once with "submitted as request N", the request waits in the owner's Inbox until they decide or you replace it, you keep working without the access, and the decision reaches you later as a message from the hub, so do not poll for it. If the owner switches off asking for your agent or SSH meanwhile, the request is withdrawn and you are told.

The owner can approve a different time than you asked: the answer then says what you asked for and what you were given, and the access lasts as given. A rejection may carry the owner's note, word for word, in the answer or the message. If the note asks you to change the request (a different time, level or reason, a card or plan), call again with the request corrected as the note says. If it says no access will be given, or that you should not ask, do not ask again.

It is refused, and nothing is asked, when the owner switched off asking for SSH access for your agent (on its Tools tab), when the owner's SSH switch is off, when the owner has added no server, when you give both until and hours or neither, when the card or plan you name is not the owner's own, does not exist or is already done or cancelled (read_board gives its number), or when you already have 25 changes of any kind waiting for the owner's decision, the most one agent may have.`;

const boardNumber = z.number().int().min(1);

const inputShape = {
  until: z
    .discriminatedUnion('kind', [
      z.object({
        kind: z.literal('hours'),
        hours: z.number().int().min(SSH_ACCESS_MIN_HOURS).max(SSH_ACCESS_MAX_HOURS),
      }),
      z.object({ kind: z.literal('none') }),
      z.object({ kind: z.literal('task'), taskId: boardNumber }),
      z.object({ kind: z.literal('plan'), planId: boardNumber }),
    ])
    .optional()
    .describe(
      "Give this or hours, not both. How long the access lasts: hours counted from the approval, none for no time limit, or until a board card or plan is done or cancelled. A card or plan must be the owner's own and still open",
    ),
  hours: z
    .number()
    .int()
    .min(SSH_ACCESS_MIN_HOURS)
    .max(SSH_ACCESS_MAX_HOURS)
    .nullable()
    .optional()
    .describe(
      'Give this or until, not both. The same as an until of hours; null for no time limit',
    ),
  level: z.enum(sshAccessLevels).optional().describe('Left out: admin'),
  reason: z
    .string()
    .min(1)
    .max(NOTE_MAX_LENGTH)
    .describe('Why you need SSH access and what you will do with it, for the owner to decide on'),
};

export const sshAccessRequestTool = (
  ops: HubOps,
  waitMs: number,
): ReturnType<typeof tool<typeof inputShape>> =>
  tool('ssh_access_request', describeTool(waitMs), inputShape, async (input, extra) => {
    try {
      const { text } = await ops.sshAccessRequest({
        until: input.until,
        hours: input.hours,
        level: input.level,
        reason: input.reason,
        signal: signalOf(extra),
      });
      return toolText(text);
    } catch (error) {
      return failure('ssh_access_request refused', error);
    }
  });
