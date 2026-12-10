import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import type { GitAction } from './LibraryChange';
import type { GitApprovalKey, GitApprovals } from './Project';
import {
  DEFAULT_GIT_APPROVALS,
  GitApprovalsUpdateSchema,
  GithubUrlSchema,
  ProjectInputSchema,
  waitsForOwner,
} from './Project';

// High tier (untrusted input). Bug caught: an address that is not a plain github.com repository
// reaching `git clone` (a file:// or ext:: address reads local files or runs a command, a leading
// dash is read as an option, userinfo or a lookalike host sends the token somewhere else).
// null means rejected; a string is the canonical form that gets stored.
const cases: Array<[name: string, input: string, expected: string | null]> = [
  ['plain repository', 'https://github.com/acme/widget', 'https://github.com/acme/widget'],
  [
    'with .git suffix, mixed case and dots, stored without the suffix',
    'https://github.com/Acme-Org/my.repo_1.git',
    'https://github.com/Acme-Org/my.repo_1',
  ],
  ['another host', 'https://gitlab.com/acme/widget', null],
  ['lookalike host', 'https://github.com.evil.example/acme/widget', null],
  ['http', 'http://github.com/acme/widget', null],
  ['file', 'file:///etc/passwd', null],
  ['ext transport', 'ext::sh -c touch% /tmp/pwned', null],
  ['scp style', 'git@github.com:acme/widget.git', null],
  ['leading dash, an option', '--upload-pack=touch /tmp/pwned', null],
  ['leading dash before the scheme', '-https://github.com/acme/widget', null],
  ['userinfo with password', 'https://user:secret@github.com/acme/widget', null],
  ['userinfo without password', 'https://user@github.com/acme/widget', null],
  ['port', 'https://github.com:8443/acme/widget', null],
  ['query', 'https://github.com/acme/widget?x=1', null],
  ['fragment', 'https://github.com/acme/widget#readme', null],
  ['extra path', 'https://github.com/acme/widget/tree/main', null],
  ['trailing slash', 'https://github.com/acme/widget/', null],
  ['trailing newline', 'https://github.com/acme/widget\n', null],
  ['dot-dot repository', 'https://github.com/acme/..', null],
  ['owner that starts with a hyphen', 'https://github.com/-acme/widget', null],
  ['missing repository', 'https://github.com/acme', null],
  ['empty', '', null],
];

describe('GithubUrlSchema', () => {
  test.each(cases)('%s', (_name, input, expected) => {
    const result = v.safeParse(GithubUrlSchema, input);
    expect(result.success ? result.output : null).toBe(expected);
  });
});

describe('ProjectInputSchema', () => {
  // High tier. Bug caught: a union of two shapes (or a lenient first one) reports a bad address as
  // a failure of the whole body, or drops it and creates an empty project the user did not ask for.
  test('a bad githubUrl fails on the githubUrl field, and an absent one is an empty project', () => {
    const bad = v.safeParse(ProjectInputSchema, { name: 'x', githubUrl: 'file:///etc/passwd' });
    expect(bad.success).toBe(false);
    expect(bad.issues?.map((issue) => v.getDotPath(issue))).toEqual(['githubUrl']);

    const empty = v.safeParse(ProjectInputSchema, { name: 'x' });
    expect(empty.success && empty.output.githubUrl).toBeUndefined();
  });
});

const every = (wait: boolean): GitApprovals => ({
  push: wait,
  prCreate: wait,
  issueCreate: wait,
  merge: wait ? 'always' : 'never',
  worktreeRemove: wait,
  workflowDispatch: wait,
});

// Only `key` on, or only `key` off: shows the action reads its own switch and no other.
const only = (key: GitApprovalKey, wait: boolean): GitApprovals => ({
  ...every(!wait),
  [key]: key === 'merge' ? (wait ? 'always' : 'never') : wait,
});

// High tier (whether an agent's git action reaches GitHub or throws work away without the owner).
// Bug caught: an action reading another action's switch (a merge running at once because pushes
// do), a first publish of the default branch to an empty repository running at once under any
// switches (the one push that lands on main without a pull request), git_merge of a local project
// not following the merge switch, or an attach of a GitHub repository ever running at once.
const gateCases: Array<
  [name: string, action: GitAction, base: string | null, key: GitApprovalKey | 'always']
> = [
  ['git_push of a worktree branch', 'push', null, 'push'],
  ['git_push that first publishes the default branch', 'push', 'main', 'always'],
  ['pr_create', 'prCreate', 'main', 'prCreate'],
  ['issue_create', 'issueCreate', null, 'issueCreate'],
  ['pr_merge', 'prMerge', 'main', 'merge'],
  ['git_merge into the local default branch', 'localMerge', 'main', 'merge'],
  ['worktree_remove of a worktree holding unsaved work', 'worktreeRemove', null, 'worktreeRemove'],
  ['workflow_dispatch', 'workflowDispatch', null, 'workflowDispatch'],
  ['git_attach_github', 'attachGithub', null, 'always'],
];

describe('waitsForOwner', () => {
  test.each(gateCases)('%s', (_name, action, base, key) => {
    const fields = { action, base };
    if (key === 'always') {
      expect([waitsForOwner(every(false), fields), waitsForOwner(every(true), fields)]).toEqual([
        true,
        true,
      ]);
      return;
    }
    expect([
      waitsForOwner(only(key, true), fields),
      waitsForOwner(only(key, false), fields),
    ]).toEqual([true, false]);
  });

  // Bug caught: a new project whose pushes, pull requests or issues wait (the owner asked for them
  // to run at once), or whose merges or work-losing removals run at once.
  test("a new project's switches", () => {
    expect(
      gateCases
        .filter(([, , , key]) => key !== 'always')
        .map(([, action, base]) => [
          action,
          waitsForOwner(DEFAULT_GIT_APPROVALS, { action, base }),
        ]),
    ).toEqual([
      ['push', false],
      ['prCreate', false],
      ['issueCreate', false],
      ['prMerge', true],
      ['localMerge', true],
      ['worktreeRemove', true],
      ['workflowDispatch', true],
    ]);
  });
});

// High tier (untrusted input deciding the gate). Bug caught: a body that changes nothing taken as
// a save, a misspelt switch silently ignored (the owner believes merges wait when they do not), or
// a value other than a boolean stored where the gate reads one.
// Bug caught: 'gated' running a git_merge at once (it has no verdict to be gated on), or the gate's
// state letting a pr_merge run at once before the hub has judged it.
describe('waitsForOwner of the merge switch', () => {
  test.each([
    ['always', true],
    ['gated', true],
    ['never', false],
  ] as const)('%s', (merge, waits) => {
    const approvals = { ...every(false), merge };
    expect([
      waitsForOwner(approvals, { action: 'prMerge', base: 'main' }),
      waitsForOwner(approvals, { action: 'localMerge', base: 'main' }),
    ]).toEqual([waits, waits]);
  });
});

describe('GitApprovalsUpdateSchema', () => {
  test.each([
    ['one switch', { merge: 'never' }, true],
    ['the gated state', { merge: 'gated' }, true],
    ['merge as a boolean', { merge: false }, false],
    ['an unknown merge state', { merge: 'sometimes' }, false],
    ['all six', every(true), true],
    ['none', {}, false],
    ['an unknown key', { merge: 'always', deploy: true }, false],
    ['a string for a boolean', { push: 'true' }, false],
    ['null', { push: null }, false],
  ] as Array<[string, unknown, boolean]>)('%s', (_name, body, accepted) => {
    expect(v.safeParse(GitApprovalsUpdateSchema, body).success).toBe(accepted);
  });
});
