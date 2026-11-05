import { expect, test } from 'bun:test';

import type { AttachmentView, ServiceVariableView } from '@shared/validation/ServiceAttachment';

import { ApiError } from '../../library/api/http';
import { readRefusal } from './refusals';
import { namesUnder, prefixesFor } from './suggest';
import { dropVariables, mergeVariables } from './variables';

const stamp = '2026-11-01T12:00:00.000Z';
const later = '2026-11-03T12:00:00.000Z';

const attachment = (id: number, env: AttachmentView['env'], updatedAt = stamp): AttachmentView => ({
  id,
  projectId: 7,
  projectName: 'ai-hub',
  service: 'postgres',
  label: 'Postgres',
  version: '17',
  isolation: 'instance-per-project',
  scope: 'project',
  user: 'hub_p7',
  databases: ['ai_hub'],
  env,
  notes: [],
  instance: {
    id: 1,
    service: 'postgres',
    version: '17',
    projectId: 7,
    port: 41531,
    state: 'running',
    failure: null,
    memoryMb: 512,
    leases: 0,
    idleStopAt: null,
    wipedAt: null,
    createdAt: stamp,
    updatedAt: stamp,
    startedAt: stamp,
  },
  sessionsUsing: [],
  failure: null,
  failureKind: null,
  lastUsedAt: null,
  createdAt: stamp,
  updatedAt,
});

const entry = (
  id: number,
  envName: string,
  extra: Partial<AttachmentView['env'][number]> = {},
): AttachmentView['env'][number] => ({
  id,
  envName,
  carries: 'url',
  database: 'ai_hub',
  isDefault: false,
  label: null,
  preview: 'postgresql://hub_p7:••••@127.0.0.1:5432/ai_hub',
  ...extra,
});

// Bug: a renamed or added variable that the Secrets lists keep showing under its old name (or not
// at all) until a reload; another attachment's variables dropped by one attachment's save; a
// removed variable left on the list; every row's "Updated" day moved by a save that changed only
// one; a removed attachment's variables left behind. Tier: High (a reducer, frontend SOP).
test.each<[string, ReadonlyArray<ServiceVariableView> | undefined, AttachmentView, Array<string>]>([
  ['nothing held yet', undefined, attachment(1, [entry(10, 'A')]), []],
  [
    'a rename, an add and a removal on one attachment, the other kept',
    [
      ...(mergeVariables([], attachment(1, [entry(10, 'A'), entry(11, 'B')])) ?? []),
      ...(mergeVariables([], attachment(2, [entry(20, 'OTHER')])) ?? []),
    ],
    attachment(1, [entry(10, 'A_RENAMED'), entry(12, 'C')], later),
    [`A_RENAMED@${later}`, `C@${later}`, `OTHER@${stamp}`],
  ],
  [
    'an unchanged variable keeps its day',
    mergeVariables([], attachment(1, [entry(10, 'A'), entry(11, 'B')])),
    attachment(1, [entry(10, 'A'), entry(11, 'B_NEW')], later),
    [`A@${stamp}`, `B_NEW@${later}`],
  ],
])('merges %s', (_name, held, saved, rows) => {
  const merged = mergeVariables(held, saved);
  expect(merged?.map((row) => `${row.envName}@${row.updatedAt}`) ?? []).toEqual(rows);
});

test('a removed attachment takes its variables with it', () => {
  const held = [
    ...(mergeVariables([], attachment(1, [entry(10, 'A')])) ?? []),
    ...(mergeVariables([], attachment(2, [entry(20, 'B')])) ?? []),
  ];
  expect(dropVariables(held, 1)?.map((row) => row.envName)).toEqual(['B']);
});

// Bug: a refusal of the whole attach (the service switched off) shown with no way to act on it; a
// refused name not routed to its field; a code a newer hub sends that this client does not know
// throwing instead of showing the hub's message; a dropped connection shown as a raw "Failed to
// fetch". Tier: High (a pure mapping of the hub's refusals, frontend SOP).
test.each<[string, unknown, { code: string | null; fields: Array<string>; link: string | null }]>([
  [
    'a whole refusal with its next step',
    new ApiError(409, 'Postgres is switched off', [], {
      error: 'Postgres is switched off',
      code: 'serviceDisabled',
    }),
    { code: 'serviceDisabled', fields: [], link: '/settings/services' },
  ],
  [
    'a refused name at its field',
    new ApiError(409, 'DB_PASSWORD is already a secret', [], {
      error: 'DB_PASSWORD is already a secret',
      code: 'envNameSecret',
      issues: [{ path: 'env.password', message: 'DB_PASSWORD is already a secret' }],
    }),
    { code: 'envNameSecret', fields: ['env.password'], link: null },
  ],
  [
    'a removal a variable still carries',
    new ApiError(409, 'SHOP2_URL still carries "shop2"', [], {
      error: 'SHOP2_URL still carries "shop2"',
      code: 'databaseCarried',
      issues: [{ path: 'removeDatabases.0', message: 'SHOP2_URL still carries "shop2"' }],
    }),
    { code: 'databaseCarried', fields: ['removeDatabases.0'], link: null },
  ],
  [
    'a code this client does not know',
    new ApiError(409, 'Something new', [], { error: 'Something new', code: 'brandNew' }),
    { code: null, fields: [], link: null },
  ],
  [
    'a dropped connection',
    new TypeError('Failed to fetch'),
    { code: null, fields: [], link: null },
  ],
])('reads %s', (_name, error, expected) => {
  const refusal = readRefusal(error);
  expect({
    code: (refusal?.code ?? null) as string | null,
    fields: [...(refusal?.fields.keys() ?? [])],
    link: refusal?.link?.to ?? null,
  }).toEqual(expected);
  expect(refusal?.message).not.toBe('');
  expect(refusal?.message).not.toContain('Failed to fetch');
});

// Bug: the names the attach dialog fills when the defaults are taken are not the service's and then
// the service's and version's (a third Postgres of a project gets names the second already holds),
// or a version's dot reaches a variable name, which the hub refuses. Tier: High (a pure function
// whose output is sent as the attachment's variable names).
test.each([
  { service: 'mysql', version: '8.4', level: 0, host: 'MYSQL_HOST', url: 'MYSQL_DATABASE_URL' },
  {
    service: 'postgres',
    version: '17',
    level: 1,
    host: 'POSTGRES_17_HOST',
    url: 'POSTGRES_17_DATABASE_URL',
  },
  {
    service: 'mysql',
    version: '8.4',
    level: 1,
    host: 'MYSQL_8_4_HOST',
    url: 'MYSQL_8_4_DATABASE_URL',
  },
])('names under prefix $level of $service $version', ({ service, version, level, host, url }) => {
  const prefix = prefixesFor(service, version)[level] ?? '';
  expect(namesUnder({ host: 'DB_HOST', url: 'DATABASE_URL' }, prefix)).toEqual({ host, url });
});
