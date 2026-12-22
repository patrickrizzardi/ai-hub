import { expect, test } from 'bun:test';

import type { ServiceInstanceView, ServiceState } from '@shared/validation/Services';

import { instanceSummary } from './instances';
import type { RecoveryCause } from './recovery';
import {
  failureWords,
  MAX_LOG_LINES,
  mergeLog,
  recoveryCause,
  recoveryClock,
  recoveringNext,
} from './recovery';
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
      line: 'A session is waiting for it · 14 s',
      action: 'stop',
      actionEnabled: false,
      wipeEnabled: false,
      wipeBlocked: '1 session is using it. Wipe it when it ends.',
    },
  ],
  [
    'recovering past the window: Stop can end it, Wipe data still waits, the clock is the hub report, not this browser clock against since',
    instance('starting', {
      // `since` on a hub clock two hours behind this browser's
      recovery: { since: '2026-11-04T09:56:48.000Z', elapsedMs: 190_000, logLines: [] },
    }),
    [],
    {
      label: 'Recovering',
      line: '3 min 10 s of up to 1 hour',
      action: 'stop',
      actionEnabled: true,
      wipeEnabled: false,
      wipeBlocked: null,
    },
  ],
  [
    'failed at the limit while replaying its log',
    instance('failed', {
      failure:
        'It was still starting after 600 s, the longest the hub waits\nLOG:  redo in progress, elapsed time: 590.00 s',
    }),
    [],
    {
      label: 'Failed',
      line: 'Still recovering at the 10 min limit · 4 min ago',
      action: 'start',
      actionEnabled: true,
      wipeEnabled: true,
      wipeBlocked: null,
    },
  ],
  [
    'failed because its log went quiet for 10 minutes while replaying',
    instance('failed', {
      failure:
        'It was still starting, and its log showed nothing new for 600 s\nLOG:  redo in progress, elapsed time: 590.00 s',
    }),
    [],
    {
      label: 'Failed',
      line: 'Its log went quiet while recovering · 4 min ago',
      action: 'start',
      actionEnabled: true,
      wipeEnabled: true,
      wipeBlocked: null,
    },
  ],
  [
    'failed still replaying, its log moving, at the 1 hour limit',
    instance('failed', {
      failure:
        'It was still starting after 3600 s, the longest the hub waits\nLOG:  redo in progress, elapsed time: 3590.00 s',
    }),
    [],
    {
      label: 'Failed',
      line: 'Still recovering at the 1 hour limit · 4 min ago',
      action: 'start',
      actionEnabled: true,
      wipeEnabled: true,
      wipeBlocked: null,
    },
  ],
  [
    'failed because its container exited while starting',
    instance('failed', { failure: 'Its container exited\nCould not load the saved data, exiting' }),
    [],
    {
      label: 'Failed',
      line: 'Stopped on its own while starting · 4 min ago',
      action: 'start',
      actionEnabled: true,
      wipeEnabled: true,
      wipeBlocked: null,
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
    instance('stopped', { service: 'mysql', updatedAt: '2026-11-01T12:00:00.000Z' }),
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
    'stopped Postgres (its data is in RAM): the line says the next start is empty, not that data is kept',
    instance('stopped', { updatedAt: '2026-11-01T12:00:00.000Z' }),
    [],
    {
      label: 'Stopped',
      line: 'Stopped 3 days ago · starts empty',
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

// Bug: a push's last ten lines appended whole, so every line already on screen shows again each 5 s;
// or a push that moved past the held lines dropped as a repeat; or the paused log's count off by
// the overlap. Tier: High (a reducer: it folds every push into what the page shows and counts).
test.each<[string, ReadonlyArray<string>, ReadonlyArray<string>, ReadonlyArray<string>, number]>([
  ['nothing held yet', [], ['a', 'b'], ['a', 'b'], 2],
  ['the same window again', ['a', 'b', 'c'], ['a', 'b', 'c'], ['a', 'b', 'c'], 0],
  ['a window that moved on by one', ['a', 'b', 'c'], ['b', 'c', 'd'], ['a', 'b', 'c', 'd'], 1],
  ['a window shorter than what is held', ['a', 'b', 'c'], ['c', 'd'], ['a', 'b', 'c', 'd'], 1],
  ['no overlap: more came than a push carries', ['a', 'b'], ['x', 'y'], ['a', 'b', 'x', 'y'], 2],
  ['an empty push', ['a'], [], ['a'], 0],
  [
    'a repeated line is matched at its longest overlap',
    ['x', 'x'],
    ['x', 'x', 'y'],
    ['x', 'x', 'y'],
    1,
  ],
])('mergeLog: %s', (_name, held, incoming, lines, added) => {
  expect(mergeLog(held, incoming)).toEqual({ lines: [...lines], added });
});

// Bug: the kept log grows without bound over a ten minute recovery. Tier: High (the same reducer's
// upper edge).
test('mergeLog keeps the newest lines up to its limit', () => {
  const held = Array.from({ length: MAX_LOG_LINES }, (_unused, index) => `line ${index}`);
  const { lines, added } = mergeLog(held, ['line 499', 'new']);
  expect([lines.length, lines.at(0), lines.at(-1), added]).toEqual([
    MAX_LOG_LINES,
    'line 1',
    'new',
    1,
  ]);
});

// Bug: the first line under Recovering names the wrong work (a Dragonfly snapshot called a crash
// replay, a Postgres crash replay called "taking longer than usual"), or a service's line is read
// for another's pattern. Tier: High (a parser of untrusted log text deciding what the owner reads).
test.each<[string, string, ReadonlyArray<string>, RecoveryCause]>([
  [
    'postgres',
    'a crash replay',
    ['LOG:  database system was not properly shut down; automatic recovery in progress'],
    'crash',
  ],
  [
    'postgres',
    'its progress line alone',
    ['LOG:  redo in progress, elapsed time: 10.00 s'],
    'crash',
  ],
  [
    'mysql',
    'a crash replay',
    ['[Note] [MY-012551] [InnoDB] Database was not shutdown normally!'],
    'crash',
  ],
  [
    'dragonfly',
    'its saved data loading',
    ['I20261112 09:41:02.141932 9 server_family.cc:1102] Loading /data/dump-summary.dfs'],
    'loading',
  ],
  ['dragonfly', 'a Postgres-looking line', ['redo in progress'], 'unknown'],
  ['postgres', 'nothing telling', ['LOG:  starting PostgreSQL 17.6'], 'unknown'],
  ['postgres', 'no lines', [], 'unknown'],
])('recoveryCause: %s, %s', (service, _name, lines, cause) => {
  expect(recoveryCause(service, lines)).toBe(cause);
});

// Bug: the clock stops at 10 min while the hub keeps waiting (10 min of 10 min for an hour), reads
// past the most the hub waits, or below zero, drops the seconds
// the owner watches tick, or does not count on between the hub's reports (about every 5 s). Tier:
// High (a formatter the recovering row shows every second).
test.each<[string, number, number, string]>([
  ['the start itself', 0, 0, '0 s of up to 1 hour'],
  ['under a minute', 59_900, 0, '59 s of up to 1 hour'],
  ['a whole minute, counted on from the report', 55_000, 5_000, '1 min of up to 1 hour'],
  ['minutes and seconds', 190_000, 2_000, '3 min 12 s of up to 1 hour'],
  ['past ten minutes, still counting', 590_000, 20_000, '10 min 10 s of up to 1 hour'],
  ['at the most the hub waits', 3_590_000, 20_000, '1 hour of up to 1 hour'],
  ['a report stamped after now on this browser', 30_000, -5_000, '30 s of up to 1 hour'],
])('recoveryClock: %s', (_name, elapsedMs, sinceReport, words) => {
  const clock = recoveryClock({ elapsedMs, reportedAt: now - sinceReport }, now);
  expect(`${clock.elapsed} ${clock.limit}`).toBe(words);
});

// Bug: a start the hub stopped after its log stalled, or after an hour of a moving log, reads as
// "Failed to start" or as a 10 minute limit that was not what ran out, and the page tells the
// owner a longer recovery may need more than 10 minutes when it was the hour that ran out. Tier:
// High (the words that say why the hub stopped a database).
test.each<[string, string, string, string, string, string]>([
  [
    'the log stood still for 10 minutes',
    'It was still starting, and its log showed nothing new for 600 s\nLOG:  redo in progress',
    'Postgres was still replaying its log, but nothing new came in its log for 10 min, so the hub stopped it. Its data is untouched.',
    'Start tries again; Wipe data starts it empty if the saved data itself is the problem.',
    'No new line for 10 min: the hub stopped it here',
    'stalled',
  ],
  [
    'the log was moving at the 1 hour ceiling',
    'It was still starting after 3600 s, the longest the hub waits\nLOG:  redo in progress',
    'Postgres was still replaying its log when the 1-hour limit ran out, so the hub stopped it. Its data is untouched.',
    'Start begins the recovery again from the beginning. Its log was still moving, so it needs longer than 1 hour.',
    'The 1-hour limit ran out: the hub stopped it here',
    'cap',
  ],
  [
    'a log that never moved, at 10 minutes',
    'It was still starting after 600 s, the longest the hub waits\nLOG:  redo in progress',
    'Postgres was still replaying its log when the 10-minute limit ran out, so the hub stopped it. Its data is untouched.',
    'Start begins the recovery again from the beginning.',
    'The 10-minute limit ran out: the hub stopped it here',
    'cap',
  ],
])('failureWords: %s', (_name, failure, lead, next, mark, cause) => {
  const words = failureWords('Postgres', 'postgres', failure);
  expect([words.lead, words.next, words.mark, words.cause]).toEqual([lead, next, mark, cause]);
});

// Bug: the line under a Recovering row says the hub waits 10 minutes and stops it, while it keeps
// waiting an hour for a log that moves. Tier: High (the promise the owner decides Stop by).
test('recoveringNext says how long the hub waits and what makes it stop', () => {
  expect(recoveringNext('Storefront', 1)).toBe(
    'The hub keeps waiting while its log shows new lines, up to 1 hour. If nothing new comes for 10 min, it stops it and marks it failed. A Storefront session is waiting for it.',
  );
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
