import { expect, test } from 'bun:test';

import type { AccountView } from '@shared/validation/Account';
import type { SecretView } from '@shared/validation/Secret';

import { sessionEntry } from '../../sessions/testServer';
import { accountView, modelToken, secretView } from '../testServer';
import { deleteAdvice, liveSessionsOn, tokenProblem } from './accounts';
import { credentialsCount, secretsSummary } from './summary';

const ready = accountView(1, 'Claude · Personal', { isDefault: true });
const tokenless = accountView(2, 'Claude · Work', { status: 'needsToken', token: null });
const git = secretView(40, { kind: 'git', name: 'GitHub token', projectId: null, envName: null });
const soon = secretView(31, { projectId: 7, expiresAt: '2026-11-10T00:00:00Z', expiresInDays: 9 });
const expired = secretView(32, { projectId: 7, status: 'expired', expiresInDays: -2 });
const fine = secretView(33, { projectId: 7 });

const project = (
  accountId: number | null,
  githubUrl: string | null,
): { id: number; accountId: number | null; githubUrl: string | null } => ({
  id: 7,
  accountId,
  githubUrl,
});

const gap = { text: 'Required', warn: true };

// Bug: the project's Credentials tab says nothing while its sessions cannot run (no account at all,
// an account with no token, a GitHub project with no git token), or counts an expiring secret of
// another project. Tier: High (it decides whether the owner is told something stops working).
test.each<
  [
    string,
    ReturnType<typeof project>,
    ReadonlyArray<SecretView>,
    ReadonlyArray<AccountView>,
    { text: string; warn: boolean } | null,
  ]
>([
  ['no accounts at all', project(null, null), [], [], gap],
  ['its own account has no token', project(2, null), [], [ready, tokenless], gap],
  [
    'following a default with no token',
    project(null, null),
    [],
    [{ ...ready, status: 'needsToken', token: null }],
    gap,
  ],
  ['a GitHub project with no git token', project(1, 'https://github.com/a/b'), [], [ready], gap],
  [
    'a GitHub project with its git token',
    project(1, 'https://github.com/a/b'),
    [git],
    [ready],
    null,
  ],
  ['a local project needs no git token', project(1, null), [], [ready], null],
  [
    'one expiring, one expired, one fine',
    project(1, null),
    [soon, expired, fine],
    [ready],
    { text: '2 expiring', warn: true },
  ],
  ['a plain count', project(1, null), [fine], [ready], { text: '1', warn: false }],
  [
    "another project's expiring secret is not counted",
    project(1, null),
    [{ ...soon, projectId: 8 }, fine],
    [ready],
    { text: '1', warn: false },
  ],
])('credentialsCount: %s', (_label, held, secrets, accounts, expected) => {
  expect(credentialsCount(held, secrets, accounts)).toEqual(expected);
});

// Bug: the count beside Settings > Secrets leaves out a gap the page itself shows (no account, an
// account with no token, no git token), or counts a Claude account's token as a project secret due.
// Tier: High (what the owner is told needs them).
test.each<
  [
    string,
    ReadonlyArray<SecretView>,
    ReadonlyArray<AccountView>,
    { required: number; expiring: number; saved: number },
  ]
>([
  ['nothing set up', [], [], { required: 2, expiring: 0, saved: 0 }],
  [
    'one account without a token, a git token',
    [git],
    [ready, tokenless],
    { required: 1, expiring: 0, saved: 1 },
  ],
  [
    'everything in place, one due and one past',
    [git, soon, expired, fine, modelToken(901, 'Claude · Personal')],
    [ready],
    { required: 0, expiring: 2, saved: 5 },
  ],
])('secretsSummary: %s', (_label, secrets, accounts, expected) => {
  expect(secretsSummary(secrets, accounts)).toEqual(expected);
});

// Bug: the remove-token confirm and the account dialog name sessions as running that are not (idle,
// retired, another account's), or leave one that is. Tier: High (it tells the owner who a removed
// token stops).
test.each<[string, Parameters<typeof sessionEntry>[1], boolean]>([
  ['running on it', { accountId: 2, state: 'running' }, true],
  ['waiting on it', { accountId: 2, state: 'waiting' }, true],
  ['idle on it', { accountId: 2, state: 'idle' }, false],
  ['running but retired', { accountId: 2, state: 'running', retired: true }, false],
  ['running on another account', { accountId: 1, state: 'running' }, false],
])('liveSessionsOn: a session %s', (_label, over, live) => {
  const found = liveSessionsOn([sessionEntry('55555555-5555-4555-8555-555555555555', over)], 2);
  expect(found.length === 1).toBe(live);
});

// Bug: one static "remove its token instead" under every refusal, which for the default account or
// one projects run on would make every session fail, and meant nothing on an account with no token.
// Tier: High (advice the owner acts on against a token that every session on the account uses).
test.each<[string, string, boolean, string | null]>([
  ['the default', 'It is the default. Make another account the default first.', true, null],
  [
    'projects on it',
    'Game server, Storefront run on it. Move them to another account first.',
    true,
    null,
  ],
  ['a running session', '1 session is running on it.', true, 'Let the running session finish'],
  ['two running sessions', '2 sessions are running on it.', true, 'Let the running session finish'],
  [
    'past sessions, with a token',
    '1 session ran on it, and deleting it would delete that session with its transcripts and usage.',
    true,
    'remove its token instead',
  ],
  [
    'past sessions, no token',
    '3 sessions ran on it, and deleting it would delete those sessions with their transcripts and usage.',
    false,
    'nothing can run on it',
  ],
  [
    'moved-on sessions, with a token',
    '1 session ran on it before moving to another account, and deleting it would delete what that session spent on it.',
    true,
    'remove its token instead',
  ],
])('deleteAdvice: %s', (_label, reason, hasToken, expected) => {
  const advice = deleteAdvice(reason, hasToken);
  if (expected === null) {
    expect(advice).toBeNull();
  } else {
    expect(advice).toContain(expected);
  }
  // an account with no token is never told to remove one
  if (!hasToken) {
    expect(advice ?? '').not.toContain('remove its token');
  }
});

// Bug: a refused token reads as fine in the picker and on the Credentials card, so a session starts
// on an account whose next turn fails. Tier: High (decides the warning on the money path).
test.each<[string, AccountView, ReturnType<typeof tokenProblem>]>([
  ['no token', tokenless, 'noToken'],
  [
    'a refused token',
    { ...ready, token: { ...modelToken(901, 'x'), testResult: 'refused' } },
    'refused',
  ],
  [
    'an accepted token',
    { ...ready, token: { ...modelToken(901, 'x'), testResult: 'accepted' } },
    null,
  ],
  ['an untested token', ready, null],
])('tokenProblem: %s', (_label, account, expected) => {
  expect(tokenProblem(account)).toBe(expected);
});
