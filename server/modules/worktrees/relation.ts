import { shortSha as short } from '../git/git';
import { REMOTE_HEAD } from '../git/hubRepo';
import { repoGit } from '../git/repoGit';

/*
 * The one judgement of how a project's own default branch in the hub repository stands against its
 * GitHub repository's default branch as last fetched, for a project that had work before it had a
 * GitHub repository: the attach (projects/attach.ts) and, until that branch is published, every
 * read that would otherwise follow GitHub's default branch (worktrees/project.ts unpublishedDefault:
 * the shared folder, a worktree's base, the push that publishes it). GitHub with no branch is
 * `empty`; a default branch already holding every commit of the hub's is `follows`; anything else
 * (GitHub naming no default branch, behind the hub's, gone separate ways, or sharing no commit with
 * it) is `refused`, with words saying what differs and what the owner can do. `phase` picks those
 * words: at the attach, which then changes nothing; or once attached, when the hub keeps the project
 * on its own branch and publishes nothing.
 */

export type Relation =
  | { kind: 'empty' }
  | { kind: 'follows'; remote: string; remoteTip: string }
  | { kind: 'refused'; text: string };

export interface Sides {
  slug: string;
  // the hub's default branch and its tip (null when it has no commit)
  local: string;
  localTip: string | null;
}

const commits = (count: number): string => `${count} ${count === 1 ? 'commit' : 'commits'}`;

// The consequence and the remedy, by phase.
const outcome = (phase: 'attach' | 'attached', local: string): { kept: string; cure: string } =>
  phase === 'attach'
    ? {
        kept: 'nothing was changed',
        cure: `Attach an empty GitHub repository (made with no README, licence or .gitignore), whose first push then publishes ${local}`,
      }
    : {
        kept: `the hub keeps the project on its own ${local}: nothing is published, and its shared folder and new worktrees stay on ${local}`,
        cure: `Empty the GitHub repository again (no branch at all), and the first approved git_push publishes ${local} there`,
      };

export const relateToGithub = async (
  repoDir: string,
  { slug, local, localTip }: Sides,
  phase: 'attach' | 'attached',
): Promise<Relation> => {
  if ((await repoGit.refsUnder(repoDir, 'refs/remotes/origin/')).size === 0) {
    return { kind: 'empty' };
  }
  const { kept, cure } = outcome(phase, local);
  const remote = await repoGit.remoteDefault(repoDir);
  const remoteTip = remote === null ? null : await repoGit.tipOf(repoDir, REMOTE_HEAD);
  if (remote === null || remoteTip === null) {
    return {
      kind: 'refused',
      text: `github.com/${slug} has branches but GitHub names none of them as its default branch, so the hub cannot tell which one this project's ${local} should follow, and ${kept}.`,
    };
  }
  if (localTip === null || (await repoGit.isAncestor(repoDir, localTip, remoteTip))) {
    return { kind: 'follows', remote, remoteTip };
  }
  const base = await repoGit.mergeBase(repoDir, localTip, remoteTip);
  if (base === null) {
    return {
      kind: 'refused',
      text: `github.com/${slug} has history that shares no commit with this project's ${local}, so following it would strand one of the two, and ${kept}. ${cure}, or use one whose ${remote} was made from this project's history.`,
    };
  }
  const ahead = await repoGit.countNotIn(repoDir, localTip, [remoteTip]);
  const behind = await repoGit.countNotIn(repoDir, remoteTip, [localTip]);
  if (behind === 0) {
    return {
      kind: 'refused',
      text: `${remote} on github.com/${slug} is ${commits(ahead)} behind this project's ${local}, and the hub never pushes onto a default branch that already has commits, so ${kept}. ${cure}.`,
    };
  }
  return {
    kind: 'refused',
    text: `${remote} on github.com/${slug} and this project's ${local} have gone separate ways since commit ${short(base)}: ${commits(ahead)} here are not on GitHub and ${commits(behind)} on GitHub are not here. The hub never merges or rewrites either side, so ${kept}. ${cure}, or bring GitHub's ${remote} up to include this project's commits first.`,
  };
};
