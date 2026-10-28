import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { GithubUrlSchema, ProjectInputSchema } from './Project';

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
