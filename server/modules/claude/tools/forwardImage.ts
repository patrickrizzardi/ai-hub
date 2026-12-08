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

export const FORWARD_IMAGE_DESCRIPTION = `Pass an image up the chain, to the agent that dispatched you or to the owner's main chat, so they see it without opening your own session. Only an image in your own session can be forwarded: one you shared or one forwarded to you. Anything else, an image of another session, one the owner attached to a message to you, or an id that does not exist, is refused with "not in your session", with no other detail. The target sees the image as it would one the owner attached.`;

const inputSchema = {
  imageId: z
    .string()
    .min(1)
    .max(100)
    .describe(
      'The id of an image in your own session: the answer of share_image, or the image id in the hub message that forwarded it to you. An image that arrived in an older message has no id: ask for it to be sent again',
    ),
  to: z.enum(['dispatcher', 'owner']),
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
