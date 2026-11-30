import type { HubCaller, HubOps } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { gitContext } from './hubGitContext';
import type { MoveSession } from './hubGitContext';
import { githubOps } from './hubGitHub';
import { localGitOps } from './hubGitLocal';
import { readGitOps } from './hubGitRead';

export type { MoveSession } from './hubGitContext';
export { gitOutcome } from './hubGitContext';

/*
 * The hub operations behind the git and GitHub tools (claude/tools/git.ts and github.ts; made in
 * hubGitLocal.ts and hubGitHub.ts from what hubGitContext.ts gives every op), bound to the
 * calling session, its user and its agent. Everything is the caller's own and nothing is the
 * model's to name: the worktree is the session's live one (worktrees/store.ts), the repository is
 * the session's project's stored GitHub address (worktrees/project.ts), the pull request is the one
 * of the worktree's branch, and the token is the user's. Every call checks the grant again
 * (hubGrant.ts stillGranted), so unticking a tool on the agent refuses the next call.
 *
 * Local git runs in the hub on the hardened path (git/repoGit.ts) and every call that writes the
 * project's repository runs under its lock (worktrees/lock.ts). GitHub is reached over its REST API
 * (github/client.ts), never the gh binary.
 *
 * The gated actions (push, opening and merging a pull request, opening an issue, removing a worktree
 * with unsaved work) go through `gated`: with the project's switch for that action off they run at
 * once (projects.gitApprovals), otherwise they become an Inbox request (library/changes.ts proposeChange, kind git) and the call
 * answers with its number at once; the owner's decision reaches the session later as a hub message
 * (changeDecisions.ts). Making or removing the session's worktree moves the session at once
 * (dispatch.ts moveSession): the step running is stopped and the next works in the new folder.
 *
 * Every answer is capped (OUTPUT_CAP) and scrubbed of the user's secret values (secrets/redact.ts),
 * on top of GitHub's own masking of its logs; a refusal the agent should read is a HubToolError.
 */

export const gitOps = (
  caller: HubCaller & { agentId: number },
  limits: HubToolLimits,
  moveSession: MoveSession,
): Pick<HubOps, 'git'> => {
  const ctx = gitContext(caller, moveSession);
  return { git: { ...localGitOps(ctx), ...readGitOps(ctx), ...githubOps(ctx, limits) } };
};
