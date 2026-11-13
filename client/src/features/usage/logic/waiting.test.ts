import type {
  WaitingBlock,
  WaitingCard,
  WaitingEvent,
  WaitingFigures,
  WaitingRow,
} from '@shared/validation/UsageCards';
import { expect, test } from 'bun:test';

import { visibleColumns } from './tableColumns';
import {
  actorLabel,
  blockKey,
  cardFigure,
  groupRows,
  moveLabel,
  planActive,
  waitingColumns,
} from './waiting';

const none = { total: 0, perCard: null };

const figures: WaitingFigures = {
  cards: 2,
  done: 1,
  cycleSecs: null,
  statuses: {
    queued: none,
    inProgress: none,
    needsReview: none,
    inReview: none,
    blockedOwner: none,
    blockedLead: none,
    backlog: none,
    parked: none,
  },
};

const plan = (status: WaitingRow['status']): WaitingRow => ({
  key: 'p',
  name: 'Plan',
  status,
  ...figures,
  list: [],
  moreCards: 0,
});

const event = (over: Partial<WaitingEvent>): WaitingEvent => ({
  fromStatus: null,
  toStatus: 'queued',
  actorKind: 'hub',
  actorName: null,
  note: null,
  at: '2026-10-14T12:00:00.000Z',
  ...over,
});

// Bug: cards of no worker or no plan are dropped from the table (its rows stop accounting for the
// cards the tiles count), or an empty row is added for an account with none.
// Tier: High (row shaping).
test('cards of no worker are a row of their own, with no list, only when there are some', () => {
  expect(groupRows([], null, 'no-worker', 'No worker')).toEqual([]);
  const [only] = groupRows([], figures, 'no-worker', 'No worker');
  expect(only).toMatchObject({
    key: 'no-worker',
    name: 'No worker',
    status: null,
    cards: 2,
    list: [],
  });
});

// Bug: a plan the owner cancelled or parked counts as Active, or one with no plan (null status)
// counts as Active or Done. Tier: High (a filter over states).
test.each<[WaitingRow['status'], boolean]>([
  [null, false],
  ['inProgress', true],
  ['queued', true],
  ['done', false],
  ['cancelled', false],
  ['parked', false],
])('a plan with status %p is active: %p', (status, active) => {
  expect(planActive(plan(status))).toBe(active);
});

// Bug: backlog and parked time (served so a card's statuses add up to its life) crowd the table at
// first, or the blocked-on-you total the tab is about is hidden. Tier: High (the columns a table
// starts with).
test('the per-worker table starts with cycle time, the working statuses and the time blocked on you', () => {
  expect(visibleColumns(waitingColumns('worker'), {}).map((column) => column.key)).toEqual([
    'name',
    'cards',
    'done',
    'cycle_avg',
    'cycle_median',
    'cycle_p95',
    'queued_avg',
    'inProgress_avg',
    'needsReview_avg',
    'inReview_avg',
    'blockedOwner_total',
    'blockedOwner_avg',
  ]);
});

// Bug: two blocks of one card share a key and one row opens the other's history, or two cards'
// blocks at the same moment collide. Tier: High (a row's identity).
test('a block is keyed by its card and the moment it was blocked', () => {
  const block = (id: number, at: string): WaitingBlock => ({
    task: { id, title: 't' },
    plan: null,
    on: 'lead',
    reason: null,
    at,
    secs: 1,
    open: false,
  });
  const first = blockKey(block(7, '2026-10-14T12:00:00.000Z'));
  expect(first).not.toBe(blockKey(block(7, '2026-10-15T12:00:00.000Z')));
  expect(first).not.toBe(blockKey(block(8, '2026-10-14T12:00:00.000Z')));
});

test.each<[Partial<WaitingCard>, { figure: string; more?: string }]>([
  [
    { cycleSecs: 3_720, status: 'done' },
    { figure: '1h 2m', more: 'Done' },
  ],
  [{ cycleSecs: null, waitsOnOwner: true, status: 'blocked' }, { figure: 'waits on you' }],
  [{ cycleSecs: null, waitsOnOwner: false, status: 'inReview' }, { figure: 'In review' }],
])('a card %p reads %p in a list', (card, shown) => {
  expect(
    cardFigure({
      id: 1,
      title: 't',
      status: 'queued',
      cycleSecs: null,
      waitsOnOwner: false,
      ...card,
    }),
  ).toEqual(shown);
});

// Bug: a move made by a deleted agent (actorName null) reads as the owner or as "null".
// Tier: High (a label over a nullable name).
test.each<[Partial<WaitingEvent>, string]>([
  [{ actorKind: 'hub', actorName: null }, 'Hub'],
  [{ actorKind: 'agent', actorName: null }, 'A deleted agent'],
  [{ actorKind: 'agent', actorName: 'executor' }, 'executor'],
  [{ actorKind: 'owner', actorName: 'Grace Hopper' }, 'Grace Hopper'],
])('the actor of %p reads %s', (over, label) => {
  expect(actorLabel(event(over))).toBe(label);
});

test('a card’s first move has no "from" side', () => {
  expect(moveLabel(event({}))).toBe('Queued');
  expect(moveLabel(event({ fromStatus: 'inReview', toStatus: 'blocked' }))).toBe(
    'In review → Blocked',
  );
});
