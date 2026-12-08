import { HubToolError } from '../claude/tools/contract';
import type { HubCaller } from '../claude/tools/contract';
import { copyAttachments, discardingOnFailure, NO_ATTACHMENTS } from '../images/pass';
import type { AttachmentIds } from '../images/pass';
import { findAgent } from '../library/agents';
import { LibraryError } from '../library/errors';
import type { ForwardSend } from './hubForward';

/*
 * Attachments an agent passes on with a question or an answer (ask_agent, answer_agent;
 * hubOps.ts). They are copied into the receiving session with the one copy every route uses
 * (images/pass.ts) and ride a hub message to it, which delivers them as blocks of that turn as an
 * owner's upload does (inbox.ts, dispatch.ts deliverHubMessage). consult_agent does not come
 * through here: a consult is a dispatch, whose own path copies them (sessions/dispatch.ts).
 */

type Sender = HubCaller & { agentId: number };

/*
 * Copies the sender's attachments `ids` into `toSessionId`, unsent; none when it gives none. A
 * refusal is a HubToolError naming the ids given, and nothing is copied then. O(ids) statements.
 */
export const copiesFor = async (
  sender: Sender,
  toSessionId: string,
  ids: Array<string> | undefined,
): Promise<AttachmentIds> => {
  if (ids === undefined || ids.length === 0) return NO_ATTACHMENTS;
  const agent = await findAgent(sender.userId, sender.agentId);
  try {
    return await copyAttachments({
      userId: sender.userId,
      fromSessionId: sender.sessionId,
      toSessionId,
      senderAgentName: agent.name,
      ids,
      kinds: 'both',
    });
  } catch (error) {
    if (error instanceof LibraryError) throw new HubToolError(error.message);
    throw error;
  }
};

// Sends the hub message that carries the copies to the receiver, and deletes the copies when it
// fails before a message took them.
export const sendWithCopies = async (
  send: ForwardSend,
  message: { sender: HubCaller; to: string; text: string; copies: AttachmentIds },
): Promise<void> => {
  const { sender, to, text, copies } = message;
  await discardingOnFailure({ userId: sender.userId, sessionId: to, copies }, async () =>
    send(to, text, sender.sessionId, copies),
  );
};
