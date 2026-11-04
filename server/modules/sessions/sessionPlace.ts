import type Session from '../../database/models/Session';
import { resolveLaunchProject } from '../projects/launch';
import { scratchPath } from '../projects/workspace';
import { placeOf } from '../worktrees/store';

// Where a run works, and for a worktree or a project's shared folder the repository mounted
// read-only beside it.
export interface Place {
  cwd: string;
  gitDir?: string;
}

/*
 * Where a continued session's run works: its project's folder, the launch checked again, or, while
 * the session has a live git worktree in that project, the worktree (worktrees/store.ts placeOf;
 * the launch is still checked, so a project detached from the agent stops the worktree too); or the
 * scratch folder of a session started with no project; null for an orphan, whose project was
 * deleted and which is never run in a scratch folder (dispatch.ts's header). A worktree is the session's
 * own: placeOf reads it by this session's id, so a dispatched child, a new session, starts in the
 * project's folder and makes its own.
 */
export const sessionPlace = async (
  userId: number,
  agentId: number,
  session: Session,
): Promise<Place | null> => {
  const { id, projectId, noProject } = session;
  if (noProject) return { cwd: scratchPath(id) };
  if (projectId === null) return null;
  const shared = await resolveLaunchProject(userId, agentId, projectId);
  return (await placeOf(userId, session)) ?? shared;
};
