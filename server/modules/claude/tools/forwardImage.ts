import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * forward_image: passes an image of the calling session on to the session that dispatched it, or to
 * the owner's main chat (sessions/hubForward.ts, images/forward.ts). Every agent has it
 * (shared/validation/Claude.ts alwaysOnHubTools), a consultant excepted as for share_image.
 */

export const FORWARD_IMAGE_DESCRIPTION =
  "Pass an image to the agent that dispatched you, or to the owner's main chat, so they see it without opening your own session. Every agent has this tool, a consultant excepted. It sends only up the chain, to the agent that dispatched you or to the owner's main chat, never to an agent you dispatched. To pass an image down, give its id in dispatch_agent's attachmentIds, on a new agent or on a follow-up to a session you started. To pass it on with a message to another agent instead, give its id in attachmentIds of consult_agent (to a consultant), of ask_agent (with a question to the agent that dispatched you) or of answer_agent (with an answer to an agent you dispatched). Only an image in your own session can be forwarded: one you shared with share_image (its imageId is in that call's answer) or one forwarded to you (its image id is in the hub message that carried it). Only a message that carries an <attachments> block gives ids: an image that arrived in an older message has no id and must be sent to you again. Anything else, an image of another session, one the owner attached to a message to you, or one that does not exist, is refused with \"not in your session\", with no other detail. `to` is \"dispatcher\", the session that dispatched you, or \"owner\", the owner's main chat: the session at the top of your chain of dispatchers, which is where the owner started the work (a session the owner handed over to an agent is the top of its own chain). It is refused when: you were not dispatched by an agent (you have no dispatcher); you are the top of your chain yourself, the owner's chat, which already shows your images; the target is your own session; the target session no longer exists, has no agent, or was handed off to a successor (the refusal names it; use \"dispatcher\" or forward to the successor's session another way). It changes only the target session: the hub stores a copy of the image there, with your agent's name and session id as its tag, and sends the target a hub message that carries the copy as an attachment, so the owner sees it in that session's chat, under the message, live and after a reload. Your own copy stays. The target agent reads the hub message, which names you and the image's new id there, and sees the image as it would one the owner attached: the message starts a run when the target is idle, and goes into its running run otherwise, as a report of an agent it dispatched does. A target that is paused holds it until it is resumed. A target inside wait_for_agents is not interrupted: the message goes into its running run at once, the wait goes on (only a report, a question to it, a take-back or the wait's time limit ends it), and the target reads the message and sees the image when that wait returns. It answers at once with the target's session id and agent name and the image's new id there, which the target can pass on again; it does not wait for the target to read it. The tool takes no caption: say what the image shows in your reply.";

const inputSchema = {
  imageId: z
    .string()
    .min(1)
    .max(100)
    .describe(
      'The id of an image in your own session: from the answer of your share_image call, or the image id in the hub message that forwarded it to you',
    ),
  to: z
    .enum(['dispatcher', 'owner'])
    .describe(
      '"dispatcher": the session that dispatched you. "owner": the owner\'s main chat, the top of your chain of dispatchers',
    ),
};

export const forwardImageTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('forward_image', FORWARD_IMAGE_DESCRIPTION, inputSchema, async ({ imageId, to }) => {
    try {
      const sent = await ops.forwardImage(imageId, to);
      return toolText(
        `Forwarded the image to ${to === 'owner' ? "the owner's main chat" : 'your dispatcher'}: session ${sent.sessionId} (${escapePromptText(sent.agentName)}). It is image ${sent.imageId} there.`,
      );
    } catch (error) {
      return failure('Forward refused', error);
    }
  });
