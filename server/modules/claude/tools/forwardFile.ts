import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * forward_file: passes a file of the calling session on to the session that dispatched it, or to
 * the owner's main chat (sessions/hubForward.ts, images/pass.ts), as forward_image does for an
 * image, and passes a file the agent shared with share_file too. Every agent has it (shared/validation/Claude.ts alwaysOnHubTools), a consultant excepted as
 * for share_image.
 */

export const FORWARD_FILE_DESCRIPTION = `Pass a file (a PDF, a text file or a Word, Excel or PowerPoint document) up the chain, to the agent that dispatched you or to the owner's main chat, so they can read it without opening your own session. Only a file in your own session can be forwarded: one a message carried to you (the owner's upload included) or one you shared. Anything else, an upload still waiting in the owner's composer, a file of another session, an image (use forward_image) or an id that does not exist, is refused with "not in your session", with no other detail. The target gets the file as it would one the owner attached: a PDF as a document, any other file as text.`;

const inputSchema = {
  fileId: z
    .string()
    .min(1)
    .max(100)
    .describe(
      'The id of a file in your own session: the `file id="…"` in the <attachments> block of the message that brought it, the file id in the hub message that forwarded it to you, or the answer of share_file. A message without that block gives no id: ask for the file to be sent again',
    ),
  to: z.enum(['dispatcher', 'owner']),
};

export const forwardFileTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('forward_file', FORWARD_FILE_DESCRIPTION, inputSchema, async ({ fileId, to }) => {
    try {
      const sent = await ops.forwardFile(fileId, to);
      return toolText(
        `Forwarded the file to ${to === 'owner' ? "the owner's main chat" : 'your dispatcher'}: session ${sent.sessionId} (${escapePromptText(sent.agentName)}). It is file ${sent.fileId} there.`,
      );
    } catch (error) {
      return failure('Forward refused', error);
    }
  });
