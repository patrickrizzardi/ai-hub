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

export const FORWARD_FILE_DESCRIPTION =
  "Pass a file (a PDF, a text file or a Word, Excel or PowerPoint document) to the agent that dispatched you, or to the owner's main chat, so they can read it without opening your own session. Every agent has this tool, a consultant excepted. It sends only up the chain, to the agent that dispatched you or to the owner's main chat, never to an agent you dispatched. To pass a file down, give its id in dispatch_agent's attachmentIds, on a new agent or on a follow-up to a session you started. To pass it on with a message to another agent instead, give its id in attachmentIds of consult_agent (to a consultant), of ask_agent (with a question to the agent that dispatched you) or of answer_agent (with an answer to an agent you dispatched). Only a file in your own session can be forwarded: one a message carried (one the owner attached to a message to you, or one passed or forwarded to you: its file id is in the <attachments> block of that message, `file id=\"…\"`; only a message that carries an <attachments> block gives ids, and a file that arrived in an older message has no id, so ask for it to be sent again), or one you shared with share_file (its fileId is in the answer of that call). Anything else, an upload still waiting in the owner's composer, a file of another session, an image (use forward_image) or an id that does not exist, is refused with \"not in your session\", with no other detail. `to` is \"dispatcher\", the session that dispatched you, or \"owner\", the owner's main chat: the session at the top of your chain of dispatchers, which is where the owner started the work (a session the owner handed over to an agent is the top of its own chain). It is refused when: you were not dispatched by an agent (you have no dispatcher); you are the top of your chain yourself, the owner's chat, which already shows your files; the target is your own session; the target session no longer exists, has no agent, or was handed off to a successor (the refusal names it; use \"dispatcher\" or forward to the successor's session another way). It changes only the target session: the hub stores a copy of the file there and sends the target a hub message that carries the copy as an attachment, so the owner sees it in that session's chat, under the message, live and after a reload. Your own copy stays. The target agent reads the hub message, which names you and the file's new id there, and gets the file as it would one the owner attached: a PDF as a document, any other file as text. The message starts a run when the target is idle, and goes into its running run otherwise, as a report of an agent it dispatched does. A target that is paused holds it until it is resumed. A target inside wait_for_agents is not interrupted: the message goes into its running run at once, the wait goes on, and the target reads the message and the file when that wait returns. It answers at once with the target's session id and agent name and the file's new id there, which the target can pass on again; it does not wait for the target to read it. The tool takes no caption: say what the file is in your reply.";

const inputSchema = {
  fileId: z
    .string()
    .min(1)
    .max(100)
    .describe(
      'The id of a file in your own session: the `file id="…"` in the <attachments> block of the message that brought it, the file id in the hub message that forwarded it to you, or the fileId share_file answered',
    ),
  to: z
    .enum(['dispatcher', 'owner'])
    .describe(
      '"dispatcher": the session that dispatched you. "owner": the owner\'s main chat, the top of your chain of dispatchers',
    ),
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
