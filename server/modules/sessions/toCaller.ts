import type { HubContext } from './hubOps';

/*
 * A hub message into the caller's own session, sent by another session: the report of one it
 * dispatched (a wake-up), a question one asks it, or an image forwarded to it (`imageIds`, images
 * of the session that wait for this message, images/send.ts claimImages); with no sender, the hub's
 * own (a hand-over). Resolves to the dispatch's answer.
 */
export const toCaller = async (
  ctx: HubContext,
  text: string,
  from: string | null,
  imageIds: Array<string> = [],
): Promise<string> =>
  ctx.dispatch(
    {
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      interrupt: false,
      skipRelevance: true,
      imageIds,
    },
    text,
    ctx.attach,
    from,
  );
