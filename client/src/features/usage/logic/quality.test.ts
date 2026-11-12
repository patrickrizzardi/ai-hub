import type { QualityCard, QualityLens, RecurringFinding } from '@shared/validation/UsageCards';
import { expect, test } from 'bun:test';

import type { AgentInfo } from './agentInfos';
import {
  aroundChange,
  cardLine,
  recurringChips,
  recurringKey,
  reviewerChips,
  weekOf,
  weekWindowStart,
} from './quality';

const DAY = 86_400_000;
const reset = '2026-11-16T00:00:00.000Z';
const windowStart = Date.parse('2026-11-09T00:00:00.000Z');
const now = Date.parse('2026-11-12T02:00:00.000Z');

// Bug: the definition-change marker lands on the wrong bar (or on one when the change is older than
// the four weeks), because the weeks are counted from now instead of from the account's weekly
// window. Tier: High (date arithmetic over the server's window rule).
test('the weekly window opens a week before the reset, or a week before now with none reported', () => {
  expect(weekWindowStart(reset, now)).toBe(windowStart);
  expect(weekWindowStart(null, now)).toBe(now - 7 * DAY);
  // a page left open past the reset it was given rolls to the new week, as the server does
  expect(weekWindowStart('2026-11-09T09:00:00.000Z', Date.parse('2026-11-09T12:00:00.000Z'))).toBe(
    Date.parse('2026-11-09T09:00:00.000Z'),
  );
});

test.each<[string, number | null]>([
  ['2026-10-18T23:59:59.000Z', null],
  ['2026-10-19T00:00:00.000Z', 0],
  ['2026-10-25T23:59:59.000Z', 0],
  ['2026-10-26T00:00:00.000Z', 1],
  ['2026-11-03T09:15:00.000Z', 2],
  ['2026-11-09T00:00:00.000Z', 3],
  ['2026-11-12T02:00:00.000Z', 3],
  ['2026-11-12T02:00:01.000Z', null],
])('weekOf(%s) is %p', (at, week) => {
  expect(weekOf(at, windowStart, now)).toBe(week);
});

// Bug: the side panel says a fix cut a finding when the weeks before and after it are swapped, or
// counts the change's own week as "before". Tier: High (derived figure).
test.each<[Array<number>, number | null, number | null, number]>([
  [[3, 4, 1, 0], 2, 7, 1],
  [[3, 4, 1, 0], 0, 0, 8],
  [[3, 4, 1, 0], 3, 8, 0],
  [[3, 4, 1, 0], null, null, 8],
])('aroundChange(%p, week %p) is before %p, since %p', (perWeek, week, before, since) => {
  expect(aroundChange(perWeek, week)).toEqual({ before, since });
});

const finding = (over: Partial<RecurringFinding>): RecurringFinding => ({
  text: 'Missing await on a db call',
  reviewer: { id: 57, name: 'code-reviewer' },
  worker: { id: 54, name: 'executor' },
  times: 5,
  tasks: 4,
  firstAt: '2026-11-03T10:00:00.000Z',
  lastAt: '2026-11-10T10:00:00.000Z',
  perWeek: [1, 1, 0, 3],
  change: 1,
  definitionChange: null,
  raised: [],
  moreRaised: 0,
  ...over,
});

// Bug: the same finding from two reviewers, or against two workers, collapses into one row's
// selection (opening one opens the other). Tier: High (identity of a row).
test('a recurring finding is identified by its text, its reviewer and its worker', () => {
  const keys = [
    finding({}),
    finding({ reviewer: { id: 58, name: 'test-quality' } }),
    finding({ worker: { id: 64, name: 'author' } }),
    finding({ text: 'Another' }),
  ].map(recurringKey);
  expect(new Set(keys).size).toBe(4);
});

// Bug: the Falling, Rising and After-a-change chips keep the wrong rows (a change of 0 counts as
// either), or a worker chip is offered for a worker with no recurring finding. Tier: Medium (filter).
test('the recurring chips follow the rows', () => {
  const rows = [
    finding({ change: -3 }),
    finding({
      text: 'B',
      change: 2,
      definitionChange: { at: '2026-11-03T09:15:00.000Z', reason: 'r' },
    }),
    finding({ text: 'C', change: 0, worker: { id: 64, name: 'author' } }),
  ];
  const chips = recurringChips(rows);
  expect(chips.map((chip) => chip.id)).toEqual([
    'all',
    'worker:executor',
    'worker:author',
    'falling',
    'rising',
    'changed',
  ]);
  const kept = (id: string): Array<string> =>
    rows.filter((row) => chips.find((chip) => chip.id === id)?.keeps?.(row)).map((row) => row.text);
  expect(kept('worker:author')).toEqual(['C']);
  expect(kept('falling')).toEqual(['Missing await on a db call']);
  expect(kept('rising')).toEqual(['B']);
  expect(kept('changed')).toEqual(['B']);
});

const lens = (name: string, agents: Array<string>): QualityLens =>
  ({ lens: name, agents }) as QualityLens;

// Bug: a model chip keeps a lens none of whose agents run on it, or is offered before the Agents
// lens says which model each agent runs on. Tier: Medium (filter).
test('a lens falls under the models of the agents that ran it', () => {
  const models = new Map<string, AgentInfo['model']>([
    ['code-reviewer', 'sonnet'],
    ['security', 'opus'],
  ]);
  expect(reviewerChips(null).map((chip) => chip.id)).toEqual(['all']);
  const chips = reviewerChips(models);
  expect(chips.map((chip) => chip.id)).toEqual(['all', 'opus', 'sonnet', 'haiku']);
  const rows = [
    lens('code', ['code-reviewer']),
    lens('security', ['security']),
    lens('x', ['gone']),
  ];
  const kept = (id: string): Array<string> =>
    rows.filter((row) => chips.find((chip) => chip.id === id)?.keeps?.(row)).map((row) => row.lens);
  expect(kept('sonnet')).toEqual(['code']);
  expect(kept('opus')).toEqual(['security']);
  expect(kept('haiku')).toEqual([]);
});

const card = (over: Partial<QualityCard>): QualityCard => ({
  id: 1,
  title: 'Board column drag',
  plan: 'Board',
  rounds: 4,
  findings: 7,
  status: 'done',
  waitsOnOwner: false,
  ...over,
});

// Bug: a card waiting on the owner reads as plain blocked, or a card with no plan shows a stray
// separator. Tier: Medium (the worker panel's list).
test('a card in a worker’s list says what it took and where it stands', () => {
  expect(cardLine(card({}))).toEqual({
    key: '1',
    name: 'Board column drag',
    figure: '4 rd · 7 found',
    more: 'Board',
  });
  expect(cardLine(card({ waitsOnOwner: true, status: 'blocked' })).more).toBe(
    'Board · waits on you',
  );
  expect(cardLine(card({ status: 'inReview', plan: null })).more).toBe('in review');
  expect(cardLine(card({ plan: null })).more).toBeUndefined();
});
