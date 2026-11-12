import { expect, test } from 'bun:test';

import type { ServiceInstanceView, ServiceState } from '@shared/validation/Services';

import { instanceSummary } from './instances';
import { tagProblem, withVersion } from './versions';

const now = Date.parse('2026-11-04T12:00:00.000Z');

const instance = (
  state: ServiceState,
  extra: Partial<ServiceInstanceView> = {},
): ServiceInstanceView => ({
  id: 1,
  service: 'postgres',
  version: '17',
  projectId: 1,
  port: 41533,
  state,
  failure: null,
  recovery: null,
  memoryMb: 512,
  leases: 0,
  idleStopAt: null,
  createdAt: '2026-11-01T12:00:00.000Z',
  updatedAt: '2026-11-04T11:56:00.000Z',
  startedAt: null,
  wipedAt: null,
  ...extra,
});

// Bug: a row offers Wipe data on an instance a session is using (the click would lose the
// session's data mid-turn, or the hub refuses with no reason shown), offers Start and Stop while
// the hub is already moving it, blocks Stop under a lease, or shows the wrong chip or line for a
// state; after a confirmed wipe the row says its data was kept (the line read the state alone).
// Tier: High (a state machine deciding which destructive action is offered).
test.each<
  [
    string,
    ServiceInstanceView,
    ReadonlyArray<string>,
    {
      label: string;
      line: string;
      action: 'start' | 'stop';
      actionEnabled: boolean;
      wipeEnabled: boolean;
      wipeBlocked: string | null;
    },
  ]
>([
  [
    'running under two named sessions: Stop allowed, Wipe blocked with the names',
    instance('running', { leases: 2 }),
    ['Storefront lead', 'Checkout fixer'],
    {
      label: 'Running',
      line: '2 sessions using it',
      action: 'stop',
      actionEnabled: true,
      wipeEnabled: false,
      wipeBlocked:
        '2 sessions are using it: Storefront lead and Checkout fixer. Wipe it when they end.',
    },
  ],
  [
    'running under a lease no attachment names (a terminal)',
    instance('running', { leases: 1 }),
    [],
    {
      label: 'Running',
      line: '1 session using it',
      action: 'stop',
      actionEnabled: true,
      wipeEnabled: false,
      wipeBlocked: '1 session is using it. Wipe it when it ends.',
    },
  ],
  [
    'running and unused: its idle stop counts down',
    instance('running', { idleStopAt: '2026-11-04T12:12:00.000Z' }),
    [],
    {
      label: 'Running',
      line: 'Unused · stops in 12 min',
      action: 'stop',
      actionEnabled: true,
      wipeEnabled: true,
      wipeBlocked: null,
    },
  ],
  [
    'running with the idle timeout off',
    instance('running'),
    [],
    {
      label: 'Running',
      line: 'Unused · kept running',
      action: 'stop',
      actionEnabled: true,
      wipeEnabled: true,
      wipeBlocked: null,
    },
  ],
  [
    'starting for a waiting session: nothing can be pressed',
    instance('starting', { leases: 1, updatedAt: '2026-11-04T11:59:46.000Z' }),
    [],
    {
      label: 'Starting',
      line: '1 session waiting for it · 14 s',
      action: 'stop',
      actionEnabled: false,
      wipeEnabled: false,
      wipeBlocked: '1 session is using it. Wipe it when it ends.',
    },
  ],
  [
    'stopping: Start waits for the stop, and the line says nothing of the data',
    instance('stopping', { updatedAt: '2026-11-04T11:59:52.000Z' }),
    [],
    {
      label: 'Stopping',
      line: 'Stopping · 8 s',
      action: 'start',
      actionEnabled: false,
      wipeEnabled: false,
      wipeBlocked: null,
    },
  ],
  [
    'failed: Start tries again and Wipe stays offered',
    instance('failed', { failure: 'FATAL: database files are incompatible' }),
    [],
    {
      label: 'Failed',
      line: 'Failed to start · 4 min ago',
      action: 'start',
      actionEnabled: true,
      wipeEnabled: true,
      wipeBlocked: null,
    },
  ],
  [
    'stopped: its data is kept',
    instance('stopped', { updatedAt: '2026-11-01T12:00:00.000Z' }),
    [],
    {
      label: 'Stopped',
      line: 'Data kept · stopped 3 days ago',
      action: 'start',
      actionEnabled: true,
      wipeEnabled: true,
      wipeBlocked: null,
    },
  ],
  [
    'stopped after a wipe: the line says the data went, and the next start is empty',
    instance('stopped', { wipedAt: '2026-11-04T11:48:00.000Z' }),
    [],
    {
      label: 'Stopped',
      line: 'Data wiped 12 min ago · starts empty',
      action: 'start',
      actionEnabled: true,
      wipeEnabled: true,
      wipeBlocked: null,
    },
  ],
  [
    'stopping for a wipe: still no claim about the data',
    instance('stopping', {
      wipedAt: '2026-11-04T11:59:58.000Z',
      updatedAt: '2026-11-04T11:59:58.000Z',
    }),
    [],
    {
      label: 'Stopping',
      line: 'Stopping · 2 s',
      action: 'start',
      actionEnabled: false,
      wipeEnabled: false,
      wipeBlocked: null,
    },
  ],
])('%s', (_name, row, sessions, expected) => {
  const summary = instanceSummary(row, sessions, now);
  expect({
    label: summary.badge.label,
    line: summary.line,
    action: summary.action,
    actionEnabled: summary.actionEnabled,
    wipeEnabled: summary.wipeEnabled,
    wipeBlocked: summary.wipeBlocked,
  }).toEqual(expected);
});

// Bug: an added version lands at the end, so an older tag added after the newest becomes the
// default every new attachment gets (the hub takes the first), or a newer major does not become
// the default, or adding reorders the owner's list. Tier: High (the ordering decides what version
// every new attachment runs).
test.each<[string, ReadonlyArray<string>, string, ReadonlyArray<string>]>([
  ['an empty list', [], '17', ['17']],
  ['a newer major goes first', ['17', '16', '15'], '18', ['18', '17', '16', '15']],
  ['an older major goes last', ['17', '16'], '15', ['17', '16', '15']],
  ['a minor goes after its floating major', ['17', '16'], '17.6', ['17', '17.6', '16']],
  ['a minor goes before an older minor', ['16.4', '16.2'], '16.3', ['16.4', '16.3', '16.2']],
  ['a variant tag sorts by its number', ['18', '16'], '17-bookworm', ['18', '17-bookworm', '16']],
  ['dotted releases compare by number, not text', ['1.9.0'], '1.38.0', ['1.38.0', '1.9.0']],
  ['a v prefix is read past', ['v1.31'], 'v1.34', ['v1.34', 'v1.31']],
  ['a tag with no number goes last', ['17'], 'latest', ['17', 'latest']],
  ['a numbered tag goes before a word', ['latest'], '17', ['17', 'latest']],
])('withVersion: %s', (_name, list, tag, expected) => {
  expect(withVersion(list, tag)).toEqual([...expected]);
});

// Bug: a tag naming another image or registry (`bitnami/postgresql:17`) is sent to the hub, or a
// tag already on the list is sent twice, or a valid tag is refused. Tier: High (validation of
// input that picks what image the hub pulls).
test.each<[string, string, string | null]>([
  ['an empty field', '  ', 'Type a tag.'],
  [
    'another image',
    'bitnami/postgresql:17',
    'That names another image. Only tags of the official postgres image are accepted, so type just the tag, such as 17.',
  ],
  [
    'a digest',
    'postgres@sha256',
    'That names another image. Only tags of the official postgres image are accepted, so type just the tag, such as 17.',
  ],
  [
    'a character a tag cannot hold',
    '17 beta',
    'A tag is letters, digits, ".", "_" and "-", at most 64, starting with a letter or digit.',
  ],
  ['a tag already allowed', '16', '16 is already on the list.'],
  ['a new tag, trimmed', ' 18 ', null],
  ['a variant tag', '17-bookworm', null],
])('tagProblem: %s', (_name, typed, expected) => {
  expect(tagProblem(typed, ['17', '16'], 'postgres', '17')).toBe(expected);
});

// Bug: the twenty-first version is sent and refused with a schema error the dialog cannot place.
// Tier: High (the boundary of the same validation).
test('tagProblem refuses a twenty-first version', () => {
  const full = Array.from({ length: 20 }, (_unused, index) => String(index + 1));
  expect(tagProblem('99', full, 'postgres', '17')).toBe('At most 20 versions; remove one first.');
  expect(tagProblem('99', full.slice(1), 'postgres', '17')).toBeNull();
});
