import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { LibraryError } from '../library/errors';
import { launchableProjects, resolveLaunchProject } from '../projects/launch';
import type { AgentProjects } from '../projects/launch';
import { liveWorktreeOf } from '../worktrees/store';
import { stillGranted } from './hubGrant';
import { moveSoonOf } from './moveSoon';
import type { MoveSession } from './moveSoon';
import { ownedSession, publishSessionUpdated } from './sessions';

/*
 * The hub operation behind change_project (claude/tools/changeProject.ts), bound to the calling
 * session, its user and its agent. It moves that one session, never another, by writing the
 * session's own row: every turn reads its folder from the row when it is prepared (dispatch.ts
 * sessionPlace), so the run that called the tool keeps the folder it started in and the next one
 * starts in the new place. A conversation resumes under any folder, since its transcript is stored
 * by session id and not by folder (claude/execute.ts), and the CLI names its own working directory
 * afresh each turn (checked live, git log --grep='follows the folder its session row names').
 *
 * Who may move where is decided here, on every call, and nowhere else: the grant is checked again
 * (hubGrant.ts stillGranted, so unticking the tool on the agent stops the next call), the session
 * is the calling user's own, and the destination goes through resolveLaunchProject, the test a
 * session start and every resume already pass: attached to the agent, the user's, ready, its
 * folder present. A project that fails it is refused with the agent's own usable projects, which
 * the same user's list_agents shows the agent anyway. The user is the bound caller's, never the
 * model's, and an id that is not a whole number never reaches a query. A session with a live git
 * worktree (worktrees/) cannot move until the worktree is removed. Called with no projectId it
 * moves nothing and says where the session is and which projects its agent may move it to, with
 * their ids, which an agent told a project by name has no other way to learn.
 */

const attachedText = ({ ready, notReady }: AgentProjects): string => {
  const names = (list: AgentProjects['ready']): string =>
    list.map(({ projectId, name }) => `${name} (projectId ${projectId})`).join(', ');
  return [
    ready.length === 0
      ? 'You have no project you can move to; the owner attaches projects to you on your agent page, or links them to your org group.'
      : `Projects you can move to: ${names(ready)}. null moves you to no project.`,
    notReady.length === 0 ? '' : `Attached but not ready to work in: ${names(notReady)}.`,
  ]
    .filter((line) => line !== '')
    .join(' ');
};

export const projectOps = (
  caller: HubCaller & { agentId: number },
  moveSession: MoveSession,
): Pick<HubOps, 'changeProject'> => ({
  changeProject: async (projectId) => {
    await stillGranted(caller, 'mcp__hub__change_project');
    const { userId, sessionId, agentId } = caller;
    const session = await ownedSession(userId, sessionId);
    const attached = (await launchableProjects(userId, [agentId])).get(agentId) ?? {
      ready: [],
      notReady: [],
    };
    if (projectId === undefined) {
      // no project named: nothing moves, and the agent is told where it is and where it may go
      const at = session.projectId;
      const current =
        session.noProject || at === null
          ? null
          : ([...attached.ready, ...attached.notReady].find((one) => one.projectId === at) ?? {
              projectId: at,
              name: `project ${at}`,
            });
      return { state: 'listed', current, ready: attached.ready, notReady: attached.notReady };
    }
    if (projectId === null) {
      if (session.noProject) return { state: 'unchanged', project: null };
    } else if (!session.noProject && session.projectId === projectId) {
      const here = attached.ready.find((project) => project.projectId === projectId);
      return { state: 'unchanged', project: here ?? { projectId, name: `project ${projectId}` } };
    }
    // a session's worktree belongs to its project: moving away would leave it unreachable to both
    // worktree_create (one per session) and worktree_remove (the session's project only)
    const worktree = await liveWorktreeOf(userId, session.id);
    if (worktree !== null) {
      throw new HubToolError(
        `This session has a worktree on branch ${worktree.branch} in its project, so it cannot move. Remove the worktree first (worktree_remove), then move.`,
      );
    }
    let project: { projectId: number; name: string } | null = null;
    if (projectId !== null) {
      try {
        await resolveLaunchProject(userId, agentId, projectId);
      } catch (error) {
        if (!(error instanceof LibraryError)) throw error;
        throw new HubToolError(
          `Project ${projectId} is not one of your projects that can be worked in. ${attachedText(attached)}`,
        );
      }
      project = attached.ready.find((one) => one.projectId === projectId) ?? null;
      if (project === null) {
        // attached and launchable a moment ago, gone from the list now: treat as refused
        throw new HubToolError(
          `Project ${projectId} cannot be worked in right now. ${attachedText(attached)}`,
        );
      }
    }
    await Session.update(
      { projectId, noProject: projectId === null },
      { where: { id: session.id, userId } },
    );
    publishSessionUpdated(userId, session.id);
    const where =
      project === null ? 'no project (an empty scratch folder)' : `the project ${project.name}`;
    moveSoonOf(
      session.id,
      moveSession,
    )(
      `You moved to ${where}, so this session now works in its folder. Carry on with your task there.`,
    );
    return { state: 'moved', project };
  },
});
