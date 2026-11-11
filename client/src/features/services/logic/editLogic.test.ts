import { expect, test } from 'bun:test';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';

import { postgresAttachment } from '../attachmentsHub';
import type { EditDraft } from './edit';
import {
  addableKinds,
  carriersOf,
  carriedLine,
  emptyDraft,
  hasChanges,
  patchOf,
  placeRefusals,
  previewFor,
} from './edit';

const attached = (over: Partial<Parameters<typeof postgresAttachment>[0]> = {}): AttachmentView =>
  postgresAttachment({
    id: 4,
    projectId: 7,
    projectName: 'Storefront',
    databases: ['shop', 'shop_test'],
    extras: [['TEST_DATABASE_URL', 'url', 'shop_test', 'Test database']],
    ...over,
  });

const entryNamed = (attachment: AttachmentView, envName: string): number => {
  const found = attachment.env.find((entry) => entry.envName === envName);
  if (found === undefined) {
    throw new Error(`No variable ${envName}`);
  }
  return found.id;
};

// Tier: High (it builds the request that drops a database and what the owner is told before it).
// Bug: the edit sends a rename whose name did not change (a needless write and a refusal for the
// name's own duplicate), sends a database for a variable that carries none, or leaves out what the
// owner removed.
test('the request holds only what the draft changed', () => {
  const attachment = attached();
  const host = entryNamed(attachment, 'DB_HOST');
  const unchanged: EditDraft = { ...emptyDraft, renames: { [host]: 'DB_HOST' } };
  expect(patchOf(attachment, unchanged).patch).toEqual({});
  expect(hasChanges(attachment, unchanged)).toBe(false);

  const draft: EditDraft = {
    addedDatabases: ['shop_e2e', '  '],
    removedDatabases: ['shop_test'],
    renames: { [host]: 'DB_HOSTNAME' },
    addedVariables: [
      { envName: 'CACHE_HOST', carries: 'host', database: 'shop', label: null },
      { envName: 'E2E_URL', carries: 'url', database: 'shop_e2e', label: 'E2E' },
      { envName: ' ', carries: 'port', database: null, label: null },
    ],
    removedVariables: [entryNamed(attachment, 'TEST_DATABASE_URL')],
  };
  const built = patchOf(attachment, draft);
  expect(built.patch).toEqual({
    rename: [{ id: host, envName: 'DB_HOSTNAME' }],
    add: [
      { envName: 'CACHE_HOST', carries: 'host' },
      { envName: 'E2E_URL', carries: 'url', database: 'shop_e2e', label: 'E2E' },
    ],
    remove: [entryNamed(attachment, 'TEST_DATABASE_URL')],
    addDatabases: ['shop_e2e'],
    removeDatabases: ['shop_test'],
  });
  // the blank name is not sent, and the second add is still the draft's third
  expect(built.added).toEqual([0, 1]);
  expect(built.renamed).toEqual([host]);
});

// Tier: High (it decides whether Save may drop a database).
// Bug: a database is dropped while a variable still carries it (the hub refuses it, after the
// owner waited), a variable the same edit removes still blocks it, or a renamed one is named by its
// old name.
const extra = (attachment: AttachmentView): number => entryNamed(attachment, 'TEST_DATABASE_URL');
const carrierCases: Array<{
  when: string;
  draft: (attachment: AttachmentView) => EditDraft;
  expected: Array<string>;
}> = [
  {
    when: 'a variable still carries it',
    draft: () => emptyDraft,
    expected: ['TEST_DATABASE_URL'],
  },
  {
    when: 'the same edit removes the variable',
    draft: (attachment: AttachmentView) => ({
      ...emptyDraft,
      removedVariables: [extra(attachment)],
    }),
    expected: [],
  },
  {
    when: 'the variable is renamed in the draft',
    draft: (attachment: AttachmentView) => ({
      ...emptyDraft,
      renames: { [extra(attachment)]: 'TEST_URL' },
    }),
    expected: ['TEST_URL'],
  },
  {
    when: 'a new variable points at it',
    draft: (attachment: AttachmentView) => ({
      ...emptyDraft,
      removedVariables: [extra(attachment)],
      addedVariables: [
        { envName: 'E2E_URL', carries: 'url' as const, database: 'shop_test', label: null },
      ],
    }),
    expected: ['E2E_URL'],
  },
  {
    when: 'a new host variable names it (a host carries no database)',
    draft: (attachment: AttachmentView) => ({
      ...emptyDraft,
      removedVariables: [extra(attachment)],
      addedVariables: [
        { envName: 'CACHE_HOST', carries: 'host' as const, database: 'shop_test', label: null },
      ],
    }),
    expected: [],
  },
];
test.each(carrierCases)(
  'the carriers of a database when $when are $expected',
  ({ draft, expected }) => {
    const attachment = attached();
    expect(carriersOf(attachment, draft(attachment), 'shop_test')).toEqual(expected);
  },
);

test('the carried line says it in the singular and the plural', () => {
  expect(carriedLine('shop_test', ['A'])).toBe(
    'A still carries shop_test. Remove that variable here (you can add one for another database), then drop the database.',
  );
  expect(carriedLine('shop_test', ['A', 'B'])).toBe(
    'A and B still carry shop_test. Remove those variables here (you can add one for another database), then drop the database.',
  );
});

// Tier: Medium (the value the dialogs preview before anything is saved).
// Bug: the preview of a variable pointed at another database still reads the first one's name, the
// session suffix is lost, or the password shows a value.
test.each([
  {
    carries: 'url',
    database: 'shop_test',
    scope: 'project',
    expected: 'postgresql://hub_p7:••••@127.0.0.1:5432/shop_test',
  },
  {
    carries: 'url',
    database: 'shop_test',
    scope: 'session',
    expected: 'postgresql://hub_p7:••••@127.0.0.1:5432/shop_test_s…',
  },
  { carries: 'database', database: 'shop', scope: 'project', expected: 'shop' },
  { carries: 'host', database: 'no database', scope: 'project', expected: '127.0.0.1' },
  { carries: 'password', database: 'no database', scope: 'project', expected: 'no value' },
  { carries: 'adminUser', database: 'no database', scope: 'project', expected: 'postgres' },
  { carries: 'adminPassword', database: 'no database', scope: 'project', expected: 'no value' },
] as const)(
  'a $carries variable of $database in a $scope attachment reads $expected',
  ({ carries, database, scope, expected }) => {
    // the titles read the words; the call takes the null they stand for
    const asked = database === 'no database' ? null : database;
    expect(previewFor(attached({ scope }), carries, asked)).toBe(
      expected === 'no value' ? null : expected,
    );
  },
);

test('a database named like the user is swapped only where the URL ends', () => {
  // the first database shares text with the user: only the last occurrence is the database
  const attachment = attached({ projectId: 7, databases: ['hub_p7', 'other'] });
  expect(previewFor(attachment, 'url', 'other')).toBe(
    'postgresql://hub_p7:••••@127.0.0.1:5432/other',
  );
});

test('a service with no database adds no database or password-less kinds that it lacks', () => {
  const attachment = attached();
  expect(addableKinds(attachment)).toEqual([
    'host',
    'port',
    'user',
    'password',
    'database',
    'url',
    'adminUser',
    'adminPassword',
  ]);
  const noDatabase: AttachmentView = {
    ...attachment,
    databases: [],
    env: attachment.env.filter((entry) => entry.carries !== 'database' && entry.carries !== 'url'),
  };
  expect(addableKinds(noDatabase)).toEqual([
    'host',
    'port',
    'user',
    'password',
    'adminUser',
    'adminPassword',
  ]);
});

// Tier: High (it puts the hub's refusal at the control that caused it).
// Bug: a refusal's path is read against the wrong list: a blank database row or a skipped rename
// shifts the index, and the message lands on a different variable or database than it names.
test('a refusal path lands on the control it came from, after blank rows are skipped', () => {
  const attachment = attached();
  const host = entryNamed(attachment, 'DB_HOST');
  const port = entryNamed(attachment, 'DB_PORT');
  const draft: EditDraft = {
    addedDatabases: ['', 'shop_e2e'],
    removedDatabases: ['shop_test'],
    renames: { [host]: 'DB_PORT', [port]: 'DB_PORT' },
    addedVariables: [
      { envName: '', carries: 'host', database: null, label: null },
      { envName: 'E2E', carries: 'port', database: null, label: null },
    ],
    removedVariables: [],
  };
  const built = patchOf(attachment, draft);
  const placed = placeRefusals(
    built,
    draft,
    new Map([
      ['rename.0', 'taken'],
      ['add.0.envName', 'reserved'],
      ['addDatabases.0', 'collides'],
      ['removeDatabases.0', 'carried'],
    ]),
  );
  expect(placed.entries.get(host)).toBe('taken');
  expect(placed.variables.get(1)).toBe('reserved');
  expect(placed.addedDatabases.get(1)).toBe('collides');
  expect(placed.removedDatabases.get('shop_test')).toBe('carried');
});
