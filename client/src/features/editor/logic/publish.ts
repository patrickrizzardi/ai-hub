import type { WorktreePublishView } from '@shared/validation/Worktree';

import { plural } from './worktrees';

/*
 * What the hub bar's git group says about an owner worktree's branch and which button it offers,
 * read from the hub's publish status (shared/validation/Worktree.ts WorktreePublishView) and the
 * count of uncommitted files. Commit… is always secondary, so the git button is the bar's one solid
 * button once nothing is left to commit, and secondary while files wait.
 */

export interface PublishLine {
  /** What the group says first, before any pull request link. */
  readonly status:
    | { readonly kind: 'behind'; readonly count: string }
    | { readonly kind: 'onGithub' }
    | { readonly kind: 'nothingToPush' };
  /** The button the group offers, if any. */
  readonly action: 'push' | 'openPr' | null;
  /** The group's button is the bar's one solid button. */
  readonly solid: boolean;
}

/**
 * The group's line for a status. Commits not on GitHub offer Push (solid once nothing is left to
 * commit); none left and GitHub's copy at HEAD offer Open PR… (solid once nothing is left to
 * commit) while the branch has no pull request;
 * none left but GitHub's copy not at HEAD (the branch holds only commits its base already has)
 * offers nothing, because there is nothing to push and a pull request would be refused.
 */
export const publishLine = (publish: WorktreePublishView, uncommitted: number): PublishLine => {
  if (publish.unpushed > 0) {
    return {
      status: { kind: 'behind', count: plural(publish.unpushed, 'commit') },
      action: 'push',
      solid: uncommitted === 0,
    };
  }
  if (!publish.onGithub) {
    return { status: { kind: 'nothingToPush' }, action: null, solid: false };
  }
  return {
    status: { kind: 'onGithub' },
    action: publish.pullRequest === null ? 'openPr' : null,
    solid: uncommitted === 0,
  };
};

/**
 * The branches a pull request can go into: the worktree's base first, then the default branch if it
 * differs (a project whose default branch the hub does not know offers only the base).
 */
export const pullTargets = (baseBranch: string, defaultBranch: string | null): Array<string> =>
  defaultBranch === null || baseBranch === defaultBranch
    ? [baseBranch]
    : [baseBranch, defaultBranch];
