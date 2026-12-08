import { runScratchOf } from '../claude/runScratch';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { shareFile } from '../files/share';
import { ImageError } from '../images/errors';
import { shareImage } from '../images/share';
import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import { stillGranted } from './hubGrant';
import { sessionPlace } from './sessionPlace';
import { ownedSession } from './sessions';

/*
 * The hub operations behind share_image (claude/tools/shareImage.ts) and share_file
 * (claude/tools/shareFile.ts), bound to the calling session,
 * its user and its agent: the grant is checked again on every call (hubGrant.ts), the folder the
 * file is read from is the session's own working directory as its row and worktree say now
 * (sessionPlace.ts), or its running agent's sandbox /tmp and HOME (claude/runScratch.ts), and the
 * image or file goes into this session alone (images/share.ts and files/share.ts confine the path).
 * The stored image or file is reported on the session's channel (`added`, an imageAdded or
 * fileAdded event) before the call answers, so a page has it before the call's result.
 */
// Reports a shared image or file on the session's channel (dispatch.ts attach).
export type SharedEmit = (
  event: Extract<SessionEvent, { type: 'imageAdded' | 'fileAdded' }>,
) => void;

export const shareOps = (
  caller: HubCaller & { agentId: number },
  added: SharedEmit,
): Pick<HubOps, 'shareImage' | 'shareFile'> => {
  // The input every share reads with: the grant checked again, and the session's folders.
  const shareInput = async (
    grant: 'mcp__hub__share_image' | 'mcp__hub__share_file',
    path: string,
  ): Promise<Parameters<typeof shareImage>[0]> => {
    await stillGranted(caller, grant);
    const { userId, sessionId, agentId } = caller;
    const session = await ownedSession(userId, sessionId);
    const place = await sessionPlace(userId, agentId, session);
    if (place === null) {
      throw new HubToolError('Your session has no working directory to read from.');
    }
    return { userId, sessionId, cwd: place.cwd, scratch: runScratchOf(sessionId), path };
  };
  // An ImageError is a refusal for the agent; anything else is a bug.
  const refusing = async <Shared>(share: () => Promise<Shared>): Promise<Shared> => {
    try {
      return await share();
    } catch (error) {
      if (error instanceof ImageError) throw new HubToolError(error.message);
      throw error;
    }
  };
  return {
    shareImage: async (path) =>
      refusing(async () => {
        const image = await shareImage(await shareInput('mcp__hub__share_image', path));
        added({ type: 'imageAdded', sessionId: caller.sessionId, image });
        return image;
      }),
    shareFile: async (path) =>
      refusing(async () => {
        const file = await shareFile(await shareInput('mcp__hub__share_file', path));
        added({ type: 'fileAdded', sessionId: caller.sessionId, file });
        return file;
      }),
  };
};
