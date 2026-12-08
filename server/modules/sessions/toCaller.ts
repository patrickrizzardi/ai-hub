import { NO_ATTACHMENTS } from '../images/pass';
import type { AttachmentIds } from '../images/pass';
import type { HubContext } from './hubOps';
import { liveEndOf } from './reports';

/*
 * A hub message into the caller's own session, sent by another session: the report of one it
 * dispatched (a wake-up), a question one asks it, or an image or file forwarded to it
 * (`attachments`, those of the session that wait for this message, images/send.ts claimAttachments); with no sender, the hub's
 * own (a hand-over). Resolves to the dispatch's answer.
 */
export const toCaller = async (
  ctx: HubContext,
  text: string,
  from: string | null,
  attachments: AttachmentIds = NO_ATTACHMENTS,
): Promise<string> =>
  ctx.dispatch(
    {
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      interrupt: false,
      skipRelevance: true,
      imageIds: attachments.imageIds,
      fileIds: attachments.fileIds,
    },
    text,
    ctx.attach,
    from,
  );

// The same into the live end of the caller's hand-offs (reports.ts liveEndOf), which is the caller
// itself when it was never handed off: a report owed to a session handed off since goes to its
// successor, whichever hand-off the report's binding was made before.
export const toLiveCaller = async (
  ctx: HubContext,
  text: string,
  from: string | null,
): Promise<string> => toCaller({ ...ctx, sessionId: liveEndOf(ctx.sessionId) }, text, from);
