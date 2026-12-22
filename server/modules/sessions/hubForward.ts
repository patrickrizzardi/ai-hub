import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';
import type {
  ForwardedFile,
  ForwardedImage,
  ForwardTarget,
  HubCaller,
  HubOps,
} from '../claude/tools/contract';
import { discardUnsentForward, copyImageForForward } from '../images/forward';
import { copyAttachments, discardUnsentCopies } from '../images/pass';
import type { AttachmentIds } from '../images/pass';
import { findAgent } from '../library/agents';
import { LibraryError } from '../library/errors';
import { refuseHandedOff } from './handedOff';
import { stillGranted } from './hubGrant';
import { forwardedFileMessage, forwardedImageMessage } from './hubMessage';
import { messageFlow } from './reports';

/*
 * The hub operation behind forward_image (claude/tools/forwardImage.ts), bound to the calling
 * session, its user and its agent. The grant is checked again on every call (hubGrant.ts).
 *
 * Who the target is, from the stored session rows, so it holds after a restart and for a session
 * with no live process:
 *  - dispatcher: the caller's parentSessionId, the session that dispatched it. A hand-off moves
 *    its children to the successor (handOff.ts), so the link always names the live session. A
 *    session the owner handed over to an agent (migration 44) has that receiver as its parent,
 *    and the hub treats the receiver as its dispatcher (reports.ts), so it is one here.
 *  - owner: the owner's main chat, the top of the parent chain: the session with no parent, or
 *    the first one the owner handed over (`handedOver`), which the owner started and which the
 *    owner's own list shows. The caller being that session is refused: it is the owner's chat.
 * The target is read from the rows at the call; it is never named by the model.
 *
 * forward_file is the same for a file (images/pass.ts copies it; any file a message carried in the
 * caller's own session may go, the owner's own uploads included, as dispatch_agent's attachmentIds
 * may pass them down).
 *
 * The image must be in the caller's own session (images/forward.ts: the one statement that copies
 * it decides). A refusal for an image that is not there is one sentence for every cause, so
 * another session's image id tells the caller nothing.
 *
 * The copy is a `forward` image in the target session, waiting unsent, then sent with the hub
 * message (forwardedImageMessage) through `send`, which delivers like a wake-up: into the target's
 * running run, else starting one, held while it is paused (dispatch.ts sendHubMessage). The message
 * claims the copy, and the transcript and the owner's `imageAdded` event show it under that
 * message. A send that fails deletes the copy. A wait_for_agents the target is in is not ended by
 * it (inbox.ts, hubOps.ts createWait): the message waits in the running run for the wait to
 * return.
 */

// dispatch.ts's sendHubMessage from the session, which carries the copy
export type ForwardSend = (
  to: string,
  text: string,
  fromSessionId: string,
  attachments: AttachmentIds,
) => Promise<void>;

const NOT_IN_SESSION =
  'That image is not in your session. Forward an image you shared with share_image or one forwarded to you, by its imageId.';

const FILE_NOT_IN_SESSION =
  'That file is not in your session. Forward a file a message carried to you, by its fileId from the <attachments> block of that message, or a file you shared with share_file, by its fileId. A video or archive you shared cannot be forwarded: no agent can read it.';

const refuse = (message: string): HubToolError => new HubToolError(message);

// The top of the session's parent chain: where the owner's main chat for it is (see the header).
// O(depth) queries; a chain longer than its row count is a loop, which the hub never makes.
// A parent link always names an existing session of the same user (sessions_parent_fkey, migration
// 23: a deleted parent sets the link to null), so a missing parent here means it was deleted since
// the link was read: refused by name, not answered with the session below it as the owner's chat.
const ownerChatOf = async (userId: number, session: Session): Promise<string> => {
  const seen = new Set<string>();
  let top = session;
  while (!top.handedOver && top.parentSessionId !== null) {
    if (seen.has(top.id)) throw new Error(`Session ${top.id} is in a loop of parent sessions`);
    seen.add(top.id);
    const parent = await Session.findOne({ where: { id: top.parentSessionId, userId } });
    if (parent === null) {
      throw refuse(
        `Session ${top.parentSessionId} dispatched this chain and was deleted just now, so the owner's chat cannot be found. Try again.`,
      );
    }
    top = parent;
  }
  return top.id;
};

// The session a forward goes to and its agent's id, once it is known to exist and to be able to run.
interface Target {
  session: Session;
  agentId: number;
}

type Noun = 'image' | 'file';

const liveTarget = async (userId: number, sessionId: string, noun: Noun): Promise<Target> => {
  const target = await Session.findOne({ where: { id: sessionId, userId } });
  if (target === null) throw refuse(`Session ${sessionId} no longer exists.`);
  await refuseHandedOff(sessionId);
  if (target.agentId === null) {
    throw refuse(
      `The agent of session ${sessionId} no longer exists, so it cannot be sent a ${noun}.`,
    );
  }
  return { session: target, agentId: target.agentId };
};

// Where the forward goes, or a refusal that says why not.
const targetOf = async (
  caller: HubCaller,
  own: Session,
  to: ForwardTarget,
  noun: Noun,
): Promise<Target> => {
  if (to === 'dispatcher') {
    if (own.parentSessionId === null) {
      throw refuse(
        `No agent dispatched you, so you have no dispatcher to forward to. The owner started this session and sees its ${noun}s in this chat.`,
      );
    }
    return liveTarget(caller.userId, own.parentSessionId, noun);
  }
  const chatId = await ownerChatOf(caller.userId, own);
  if (chatId === own.id) {
    throw refuse(
      `You are the owner's chat: the owner started this session or it was handed to an agent, and sees its ${noun}s here. Nothing to forward.`,
    );
  }
  return liveTarget(caller.userId, chatId, noun);
};

// Everything a forward needs once the caller's own row and the target are known.
interface Route {
  own: Session;
  target: Session;
  sender: { name: string };
  receiver: { name: string };
}

// Where a forward from the caller goes, and the two agents' names, or a refusal that says why not.
const routeOf = async (
  caller: HubCaller & { agentId: number },
  to: ForwardTarget,
  noun: Noun,
): Promise<Route> => {
  const { userId, sessionId, agentId } = caller;
  const own = await Session.findOne({ where: { id: sessionId, userId } });
  if (own === null) throw refuse('Your session no longer exists.');
  const { session: target, agentId: targetAgentId } = await targetOf(caller, own, to, noun);
  // a session is not its own parent and the top of its own chain is refused above, so this guards
  // a chain that loops back to the caller
  if (target.id === sessionId) {
    throw refuse('That is your own session; there is nothing to forward.');
  }
  const [sender, receiver] = await Promise.all([
    findAgent(userId, agentId),
    findAgent(userId, targetAgentId),
  ]);
  return { own, target, sender, receiver };
};

export const forwardOps = (
  caller: HubCaller & { agentId: number },
  send: ForwardSend,
): Pick<HubOps, 'forwardImage' | 'forwardFile'> => ({
  forwardImage: async (imageId, to): Promise<ForwardedImage> => {
    await stillGranted(caller, 'mcp__hub__forward_image');
    const { userId, sessionId } = caller;
    const { target, sender, receiver } = await routeOf(caller, to, 'image');
    const copy = await copyImageForForward({
      userId,
      fromSessionId: sessionId,
      imageId,
      toSessionId: target.id,
      senderAgentName: sender.name,
    });
    if (copy === null) throw refuse(NOT_IN_SESSION);
    try {
      const text = forwardedImageMessage({ name: sender.name, sessionId }, copy.id);
      await send(target.id, text, sessionId, { imageIds: [copy.id], fileIds: [] });
    } catch (error) {
      await discardUnsentForward(userId, copy.id);
      if (error instanceof LibraryError) throw refuse(error.message);
      throw error;
    }
    messageFlow(userId, sessionId, target.id, 'delegate');
    return { to, sessionId: target.id, agentName: receiver.name, imageId: copy.id };
  },
  forwardFile: async (fileId, to): Promise<ForwardedFile> => {
    await stillGranted(caller, 'mcp__hub__forward_file');
    const { userId, sessionId } = caller;
    const { target, sender, receiver } = await routeOf(caller, to, 'file');
    const copies = await copyAttachments({
      userId,
      fromSessionId: sessionId,
      toSessionId: target.id,
      senderAgentName: sender.name,
      ids: [fileId],
      kinds: 'files',
    }).catch((error: unknown) => {
      // one sentence for every cause (see the header)
      if (error instanceof LibraryError) throw refuse(FILE_NOT_IN_SESSION);
      throw error;
    });
    const [copyId] = copies.fileIds;
    if (copyId === undefined) throw refuse(FILE_NOT_IN_SESSION);
    try {
      const text = forwardedFileMessage({ name: sender.name, sessionId }, copyId);
      await send(target.id, text, sessionId, copies);
    } catch (error) {
      await discardUnsentCopies(userId, target.id, copies);
      if (error instanceof LibraryError) throw refuse(error.message);
      throw error;
    }
    messageFlow(userId, sessionId, target.id, 'delegate');
    return { to, sessionId: target.id, agentName: receiver.name, fileId: copyId };
  },
});
