import { expect, test } from 'bun:test';

import type { SecretEventView } from '@shared/validation/Secret';

import { logLines } from './events';

const event = (id: number, over: Partial<SecretEventView>): SecretEventView => ({
  id,
  secretId: id,
  kind: 'project',
  action: 'created',
  name: 'Stripe test key',
  previousName: null,
  envName: 'STRIPE_TEST_KEY',
  projectId: 1,
  at: '2026-11-03T09:12:00.000Z',
  ...over,
});

const project = (id: number | null): string => (id === 1 ? 'Storefront' : 'Game server');
const text = (events: ReadonlyArray<SecretEventView>): Array<string> =>
  logLines(events, project).map((line) => line.parts.map((part) => part.text).join(''));

// Bug: one import of three variables shows as three lines, two imports made at different moments
// (or into different projects) merge into one, or a line names the wrong project or account.
// Tier: High (a formatter whose grouping decides what the change log says happened).
test.each<[string, ReadonlyArray<SecretEventView>, ReadonlyArray<string>]>([
  [
    'an import is one line',
    [
      event(3, { action: 'imported', envName: 'A' }),
      event(2, { action: 'imported', envName: 'B' }),
      event(1, { action: 'imported', envName: 'C' }),
    ],
    ['You imported 3 variables into Storefront'],
  ],
  [
    'imports at two moments stay apart',
    [
      event(2, { action: 'imported', envName: 'A' }),
      event(1, { action: 'imported', envName: 'B', at: '2026-11-02T09:00:00.000Z' }),
    ],
    ['You imported A into Storefront', 'You imported B into Storefront'],
  ],
  [
    'imports into two projects stay apart',
    [
      event(2, { action: 'imported', envName: 'A' }),
      event(1, { action: 'imported', envName: 'B', projectId: 2 }),
    ],
    ['You imported A into Storefront', 'You imported B into Game server'],
  ],
  [
    'a project moved onto and off an account',
    [
      event(2, {
        kind: 'model',
        action: 'assigned',
        name: 'Claude · Work',
        envName: null,
        projectId: 2,
      }),
      event(1, { kind: 'model', action: 'unassigned', name: 'Claude · Work', envName: null }),
    ],
    [
      'You moved Game server to Claude · Work',
      'You moved Storefront off Claude · Work, back to the default',
    ],
  ],
  [
    // Bug: a service password read "You added the token for Dragonfly 1.38.0 password (attachment
    // 2)": the owner added nothing, and the row id means nothing to them
    'a service password the hub made and removed',
    [
      event(2, {
        kind: 'service',
        action: 'deleted',
        name: 'Postgres 17 password (attachment 12)',
        envName: null,
      }),
      event(1, {
        kind: 'service',
        name: 'Dragonfly 1.38.0 password (attachment 2)',
        envName: null,
        projectId: 2,
      }),
    ],
    [
      'The hub removed the password for Postgres 17 in Storefront',
      'The hub made the password for Dragonfly 1.38.0 in Game server',
    ],
  ],
  [
    'a rename names both names',
    [event(1, { action: 'renamed', previousName: 'Stripe key', name: 'Stripe test key' })],
    ['You renamed Stripe key to Stripe test key in Storefront'],
  ],
  [
    'a variable switched to plain config and back',
    [event(2, { action: 'made-secret' }), event(1, { action: 'made-plain' })],
    [
      'You made STRIPE_TEST_KEY in Storefront a secret: agents’ output now hides it',
      'You made STRIPE_TEST_KEY in Storefront plain config: agents’ output no longer hides it',
    ],
  ],
  [
    'the GitHub token and an account token',
    [
      event(2, {
        kind: 'git',
        action: 'replaced',
        name: 'GitHub token',
        envName: null,
        projectId: null,
      }),
      event(1, {
        kind: 'model',
        action: 'replaced',
        name: 'Claude · Work',
        envName: null,
        projectId: null,
      }),
    ],
    ['You replaced the GitHub token', 'You replaced the token for Claude · Work'],
  ],
])('logLines: %s', (_label, events, lines) => {
  expect(text(events)).toEqual([...lines]);
});
