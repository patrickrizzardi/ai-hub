import { expect, test } from 'bun:test';

import type { SessionView } from '../api/types';
import type { AgentFilter } from './filterTree';
import { filterTree, hasMatch, readFilter, visibleNodes, writeFilter } from './filterTree';

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Fields = Pick<
  SessionView,
  'id' | 'parentSessionId' | 'state' | 'pause' | 'lastOutcome' | 'mode'
>;

/** One session in the given state, dispatched by `parent`. */
const entry = (id: number, parent: number | null, state: Partial<Fields> = {}): Fields => ({
  id: uuid(id),
  parentSessionId: parent === null ? null : uuid(parent),
  state: 'idle',
  pause: 'none',
  lastOutcome: 'finished',
  mode: 'work',
  ...state,
});

// Every state the tree can show, and which filter lists it. Tier: High (the predicate that decides which rows the user sees).
const states: ReadonlyArray<readonly [string, Partial<Fields>, AgentFilter | 'all-only']> = [
  ['running', { state: 'running', lastOutcome: null }, 'running'],
  ['waiting on its agents', { state: 'waiting', lastOutcome: null }, 'running'],
  ['asking its dispatcher (state waiting)', { state: 'waiting' }, 'running'],
  ['asking Chief (state waiting)', { state: 'waiting' }, 'running'],
  ['pausing while running', { state: 'running', pause: 'pausing' }, 'running'],
  ['pausing while waiting', { state: 'waiting', pause: 'pausing' }, 'running'],
  ['paused', { pause: 'paused' }, 'running'],
  ['paused with no outcome', { pause: 'paused', lastOutcome: null }, 'running'],
  ['back brief waiting for approval', { mode: 'brief', lastOutcome: 'finished' }, 'running'],
  ['finished', { lastOutcome: 'finished' }, 'done'],
  ['failed', { lastOutcome: 'failed' }, 'done'],
  ['stopped', { lastOutcome: 'stopped' }, 'done'],
  ['interrupted', { lastOutcome: 'interrupted' }, 'done'],
  ['stalled', { lastOutcome: 'stalled' }, 'done'],
  ['a brief that failed', { mode: 'brief', lastOutcome: 'failed' }, 'done'],
  ['a brief that was stopped', { mode: 'brief', lastOutcome: 'stopped' }, 'done'],
  ['never run', { lastOutcome: null }, 'all-only'],
];

test.each(states)('filterTree: %s', (_, state, listedUnder) => {
  // the root is a finished session, so the child's own role is the only thing that varies
  const tree = [entry(1, null, { lastOutcome: 'finished' }), entry(2, 1, state)];
  const childRole = (filter: AgentFilter): string | undefined =>
    filterTree(tree, filter).get(uuid(2));
  expect(childRole('all')).toBe('match');
  expect(childRole('running')).toBe(listedUnder === 'running' ? 'match' : undefined);
  expect(childRole('done')).toBe(listedUnder === 'done' ? 'match' : undefined);
});

test('filterTree keeps every ancestor of a match as a context row, and hides the rest', () => {
  const tree = [
    entry(1, null),
    entry(2, 1),
    entry(3, 2, { state: 'running' }),
    entry(4, 2),
    entry(5, 1),
  ];
  const roles = filterTree(tree, 'running');
  expect(Object.fromEntries(roles)).toEqual({
    [uuid(1)]: 'context',
    [uuid(2)]: 'context',
    [uuid(3)]: 'match',
  });
});

test('filterTree shows an ancestor that matches as a match, not as context', () => {
  const tree = [entry(1, null, { state: 'waiting' }), entry(2, 1, { state: 'running' })];
  const roles = filterTree(tree, 'running');
  expect(roles.get(uuid(1))).toBe('match');
  expect(roles.get(uuid(2))).toBe('match');
});

test('filterTree always shows the root, as context when nothing matches', () => {
  const tree = [entry(1, null), entry(2, 1)];
  const roles = filterTree(tree, 'running');
  expect([...roles]).toEqual([[uuid(1), 'context']]);
  expect(hasMatch(roles)).toBe(false);
  expect(hasMatch(filterTree(tree, 'done'))).toBe(true);
});

test('filterTree lists a never-run root under All and as context otherwise', () => {
  const tree = [entry(1, null, { lastOutcome: null })];
  expect(filterTree(tree, 'all').get(uuid(1))).toBe('match');
  expect(filterTree(tree, 'running').get(uuid(1))).toBe('context');
  expect(filterTree(tree, 'done').get(uuid(1))).toBe('context');
});

test('filterTree hangs a row whose parent is not in the tree under the root, as the tree is drawn', () => {
  const tree = [entry(1, null, { state: 'running' }), entry(2, 99, { state: 'running' })];
  const roles = filterTree(tree, 'done');
  expect([...roles]).toEqual([[uuid(1), 'context']]);
  const done = [entry(1, null, { state: 'running' }), entry(2, 99)];
  expect(filterTree(done, 'done').get(uuid(1))).toBe('context');
  expect(filterTree(done, 'done').get(uuid(2))).toBe('match');
});

test('filterTree of an empty tree shows nothing', () => {
  expect(filterTree([], 'running').size).toBe(0);
});

test('visibleNodes drops hidden rows and flags context rows', () => {
  const node = (id: number): Parameters<typeof visibleNodes>[0][number] => ({
    id: uuid(id),
    depth: 0,
    name: `agent ${id}`,
    task: 'task',
    status: 'done',
    step: 'Done',
    elapsed: '',
  });
  const roles = new Map<string, 'match' | 'context'>([
    [uuid(1), 'context'],
    [uuid(3), 'match'],
  ]);
  const shown = visibleNodes([node(1), node(2), node(3)], roles);
  expect(shown.map((row) => [row.id, row.context])).toEqual([
    [uuid(1), true],
    [uuid(3), undefined],
  ]);
});

// Bug class: a stored value that is missing or unknown must not break the panel. Tier: High (parses stored input).
test.each([
  ['missing', null, 'all'],
  ['unknown', 'everything', 'all'],
  ['empty', '', 'all'],
  ['all', 'all', 'all'],
  ['running', 'running', 'running'],
  ['done', 'done', 'done'],
])('readFilter: %s', (_, stored, filter) => {
  window.localStorage.clear();
  if (stored !== null) {
    window.localStorage.setItem('agentPane.filter', stored);
  }
  expect(readFilter()).toBe(filter as AgentFilter);
});

test('writeFilter stores the choice under agentPane.filter, and readFilter reads it back', () => {
  window.localStorage.clear();
  writeFilter('done');
  expect(window.localStorage.getItem('agentPane.filter')).toBe('done');
  expect(readFilter()).toBe('done');
});
