import type { SessionImage } from '../../../shared/validation/SessionImage';
import { runScratchOf } from '../claude/runScratch';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { ImageError } from '../images/errors';
import { shareImage } from '../images/share';
import { stillGranted } from './hubGrant';
import { sessionPlace } from './sessionPlace';
import { ownedSession } from './sessions';

/*
 * The hub operation behind share_image (claude/tools/shareImage.ts), bound to the calling session,
 * its user and its agent: the grant is checked again on every call (hubGrant.ts), the folder the
 * file is read from is the session's own working directory as its row and worktree say now
 * (sessionPlace.ts), or its running agent's sandbox /tmp and HOME (claude/runScratch.ts), and the
 * image goes into this session alone (images/share.ts confines the path).
 * The stored image is reported on the session's channel (`added`, an imageAdded event) before the
 * call answers, so a page has it before the call's result.
 */
export const imageOps = (
  caller: HubCaller & { agentId: number },
  added: (image: SessionImage) => void,
): Pick<HubOps, 'shareImage'> => ({
  shareImage: async (path) => {
    await stillGranted(caller, 'mcp__hub__share_image');
    const { userId, sessionId, agentId } = caller;
    const session = await ownedSession(userId, sessionId);
    const place = await sessionPlace(userId, agentId, session);
    if (place === null) {
      throw new HubToolError('Your session has no working directory to read from.');
    }
    try {
      const image = await shareImage({
        userId,
        sessionId,
        cwd: place.cwd,
        scratch: runScratchOf(sessionId),
        path,
      });
      added(image);
      return image;
    } catch (error) {
      if (error instanceof ImageError) throw new HubToolError(error.message);
      throw error;
    }
  },
});
