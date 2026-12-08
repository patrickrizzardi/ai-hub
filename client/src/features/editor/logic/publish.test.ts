import { expect, test } from 'bun:test';

import type { WorktreePublishView } from '@shared/validation/Worktree';

import type { PublishLine } from './publish';
import { publishLine, pullTargets } from './publish';

const status = (over: Partial<WorktreePublishView>): WorktreePublishView => ({
  worktreeId: 1,
  branch: 'patrick/fix-cart',
  baseBranch: 'dev',
  github: true,
  head: 'abc',
  unpushed: 0,
  onGithub: true,
  latestSubject: 'fix(cart): keep the coupon',
  pullRequest: null,
  ...over,
});

// High tier (the state table of the git group). Catches: two solid buttons at once, Push offered
// with nothing to push, Open PR offered for a branch GitHub does not hold at HEAD or that has a
// pull request already.
test.each<[string, WorktreePublishView, number, PublishLine]>([
  [
    'commits waiting and files uncommitted: Push is secondary',
    status({ unpushed: 2, onGithub: false }),
    3,
    { status: { kind: 'behind', count: '2 commits' }, action: 'push', solid: false },
  ],
  [
    'commits waiting and all committed: Push is solid',
    status({ unpushed: 1, onGithub: false }),
    0,
    { status: { kind: 'behind', count: '1 commit' }, action: 'push', solid: true },
  ],
  [
    'new commits after a pull request: Push, the link stays with the caller',
    status({ unpushed: 1, onGithub: false, pullRequest: { number: 612, url: 'u' } }),
    0,
    { status: { kind: 'behind', count: '1 commit' }, action: 'push', solid: true },
  ],
  [
    'pushed, no pull request: Open PR',
    status({}),
    0,
    { status: { kind: 'onGithub' }, action: 'openPr', solid: true },
  ],
  [
    'pushed, no pull request, files uncommitted: Open PR is secondary (Commit… is always secondary)',
    status({}),
    2,
    { status: { kind: 'onGithub' }, action: 'openPr', solid: false },
  ],
  [
    'pushed, pull request open: no button',
    status({ pullRequest: { number: 612, url: 'u' } }),
    0,
    { status: { kind: 'onGithub' }, action: null, solid: true },
  ],
  [
    'nothing to push and GitHub not at HEAD: no button',
    status({ onGithub: false }),
    0,
    { status: { kind: 'nothingToPush' }, action: null, solid: false },
  ],
])('%s', (_name, publish, uncommitted, expected) => {
  expect(publishLine(publish, uncommitted)).toEqual(expected);
});

test('a pull request goes into the base, or the default branch too when they differ', () => {
  expect(pullTargets('dev', 'main')).toEqual(['dev', 'main']);
  expect(pullTargets('main', 'main')).toEqual(['main']);
  expect(pullTargets('dev', null)).toEqual(['dev']);
});
