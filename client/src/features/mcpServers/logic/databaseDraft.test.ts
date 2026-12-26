import { expect, test } from 'bun:test';

import type { McpServerView } from '@shared/validation/McpServer';

import type { DatabaseDraft } from './databaseDraft';
import {
  blankDatabaseDraft,
  createDatabaseBodyOf,
  databaseDraftOf,
  databaseProblems,
  patchDatabaseBodyOf,
  deleteWarningOf,
  withKind,
  withoutProblemsOf,
} from './databaseDraft';

const filledDraft = (changes: Partial<DatabaseDraft> = {}): DatabaseDraft => ({
  ...blankDatabaseDraft('prod_orders'),
  host: 'orders.internal',
  username: 'hub_readonly',
  ...changes,
});

const savedDatabase = (
  changes: Partial<NonNullable<McpServerView['database']>> = {},
): McpServerView => ({
  id: 7,
  name: 'prod_orders',
  url: 'postgres://orders.internal:5432',
  ssh: null,
  database: {
    kind: 'postgres',
    host: 'orders.internal',
    port: 5432,
    name: null,
    username: 'hub_readonly',
    tls: false,
    caPem: null,
    bastionServerId: null,
    hasPassword: true,
    ...changes,
  },
  hasKey: false,
  auth: 'none',
  oauthClientId: null,
  oauthClientSecretHeld: false,
  oauthExpiresAt: null,
  oauthRenewable: false,
  oauthSettings: null,
  oauthConnectResult: null,
  testedAt: null,
  testResult: null,
  agentIds: [],
});

test('a new database sends its whole configuration and a password only when one was typed', () => {
  expect(createDatabaseBodyOf(filledDraft())).toEqual({
    name: 'prod_orders',
    database: {
      kind: 'postgres',
      host: 'orders.internal',
      port: 5432,
      name: null,
      username: 'hub_readonly',
      tls: false,
      caPem: null,
      bastionServerId: null,
    },
  });
  const withPassword = createDatabaseBodyOf(
    filledDraft({
      password: 's3cret',
      route: 'bastion',
      bastionServerId: '4',
      databaseName: 'orders',
    }),
  );
  expect(withPassword.database).toMatchObject({
    password: 's3cret',
    bastionServerId: 4,
    name: 'orders',
  });
});

test('a CA certificate goes out only while TLS is on', () => {
  const pem = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----';
  expect(createDatabaseBodyOf(filledDraft({ tls: true, caPem: pem })).database?.caPem).toBe(pem);
  expect(createDatabaseBodyOf(filledDraft({ tls: false, caPem: pem })).database?.caPem).toBeNull();
});

test('a Redis entry with no username sends none', () => {
  const body = createDatabaseBodyOf(withKind(filledDraft({ username: '' }), 'redis'));
  expect(body.database).toMatchObject({ kind: 'redis', port: 6379, username: null });
});

test('the port follows a change of kind until the owner types their own', () => {
  expect(withKind(blankDatabaseDraft(), 'mysql').port).toBe('3306');
  expect(withKind(blankDatabaseDraft(), 'redis').port).toBe('6379');
  expect(withKind(filledDraft({ port: '15432', portTyped: true }), 'mysql').port).toBe('15432');
});

test('an edit with nothing changed sends nothing', () => {
  const saved = savedDatabase();
  expect(patchDatabaseBodyOf(saved, databaseDraftOf(saved))).toBeNull();
});

test('a rename alone sends only the name, so the stored Test stays', () => {
  const saved = savedDatabase();
  expect(patchDatabaseBodyOf(saved, { ...databaseDraftOf(saved), name: 'orders_prod' })).toEqual({
    name: 'orders_prod',
  });
});

test('a changed field resends the whole configuration, and the password stays out to keep it', () => {
  const saved = savedDatabase();
  const patch = patchDatabaseBodyOf(saved, {
    ...databaseDraftOf(saved),
    host: 'orders-2.internal',
  });
  expect(patch).toEqual({
    database: {
      kind: 'postgres',
      host: 'orders-2.internal',
      port: 5432,
      name: null,
      username: 'hub_readonly',
      tls: false,
      caPem: null,
      bastionServerId: null,
    },
  });
});

test('Replace sends the typed password, Remove sends null, an empty Replace sends nothing', () => {
  const saved = savedDatabase();
  const base = databaseDraftOf(saved);
  expect(
    patchDatabaseBodyOf(saved, { ...base, passwordChoice: 'replace', password: 'new-one' })
      ?.database,
  ).toMatchObject({ password: 'new-one', host: 'orders.internal' });
  expect(patchDatabaseBodyOf(saved, { ...base, passwordChoice: 'remove' })?.database).toMatchObject(
    {
      password: null,
    },
  );
  expect(
    patchDatabaseBodyOf(saved, { ...base, passwordChoice: 'replace', password: '' }),
  ).toBeNull();
});

test('a password typed on an entry that has none saved is sent without a Replace choice', () => {
  const saved = savedDatabase({ hasPassword: false });
  const typed = { ...databaseDraftOf(saved), password: 'first-one' };
  expect(patchDatabaseBodyOf(saved, typed)?.database).toMatchObject({ password: 'first-one' });
  const kept = savedDatabase({ hasPassword: true });
  expect(patchDatabaseBodyOf(kept, { ...databaseDraftOf(kept), password: 'ignored' })).toBeNull();
});

test('switching the route to Directly drops the bastion from the configuration', () => {
  const saved = savedDatabase({ bastionServerId: 4 });
  const patch = patchDatabaseBodyOf(saved, { ...databaseDraftOf(saved), route: 'direct' });
  expect(patch?.database).toMatchObject({ bastionServerId: null });
});

test('each check names its field in the mockup’s words, and a good draft has none', () => {
  expect(databaseProblems(filledDraft(), [])).toEqual({});
  const problems = databaseProblems(
    filledDraft({
      name: 'Prod',
      route: 'bastion',
      host: ' ',
      port: '70000',
      username: '',
      tls: true,
      caPem: 'not a certificate',
    }),
    [],
  );
  expect(problems).toEqual({
    name: 'Use lowercase letters, digits and “_”, starting with a letter.',
    bastion: 'Pick the SSH server to go through, or choose Directly.',
    host: 'The database’s host name or IP.',
    port: 'A port from 1 to 65535.',
    username: 'The user the hub signs in as.',
    caPem: 'A PEM certificate starts with -----BEGIN CERTIFICATE-----.',
  });
});

test('a name another entry holds is refused, and an empty name asks for one', () => {
  expect(databaseProblems(filledDraft(), ['prod_orders']).name).toBe(
    'Another server already has this name.',
  );
  expect(databaseProblems(filledDraft({ name: '' }), []).name).toBe('Give it a name.');
});

test('Redis takes a DB number from 0 to 15 or none, and needs no username', () => {
  const redis = (changes: Partial<DatabaseDraft>): DatabaseDraft =>
    filledDraft({ kind: 'redis', port: '6379', username: '', ...changes });
  expect(databaseProblems(redis({ databaseName: '15' }), [])).toEqual({});
  expect(databaseProblems(redis({ databaseName: '' }), [])).toEqual({});
  expect(databaseProblems(redis({ databaseName: '16' }), []).databaseName).toBe(
    'A DB number from 0 to 15, or empty.',
  );
});

test('typing in a field clears only that field’s problem', () => {
  const problems = { host: 'The database’s host name or IP.', port: 'A port from 1 to 65535.' };
  expect(withoutProblemsOf(problems, { host: 'db.internal' })).toEqual({
    port: 'A port from 1 to 65535.',
  });
  expect(
    withoutProblemsOf({ bastion: 'Pick one' }, { route: 'direct', bastionServerId: '' }),
  ).toEqual({});
  expect(withoutProblemsOf({ caPem: 'bad' }, { tls: false })).toEqual({});
});

test('the delete warning counts the agents and mentions a password only when one is sealed', () => {
  expect(deleteWarningOf('prod_orders', 3, true)).toBe(
    'Delete prod_orders? 3 agents lose its tool at once. Its sealed password goes too. This can’t be undone.',
  );
  expect(deleteWarningOf('cache', 1, false)).toBe(
    'Delete cache? 1 agent loses its tool at once. This can’t be undone.',
  );
  expect(deleteWarningOf('cache', 0, false)).toBe(
    'Delete cache? No agent uses it. This can’t be undone.',
  );
});
