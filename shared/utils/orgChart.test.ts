import { describe, expect, test } from 'bun:test';
import { lineRefusal } from './orgChart';
import type { Chart, LineCandidate, LineRefusalReason } from './orgChart';

/*
 * The org chart's line rules (orgChart.ts), High tier (authorization: a delegate line is what lets
 * one agent dispatch another). One row per edge the rules have; the rows past eight are the
 * consult exemptions, a delegate line onto a seat that already has a delegator (allowed: the writer
 * replaces the old line, so the rows after it prove the loop rules still hold when the target has
 * one), and a line being changed, each a way the chart could let through a loop or refuse a legal
 * line.
 *
 * The chart: Chief → Lead → Worker → Sixth by delegate lines, Tester consulting Chief, and Loner
 * placed with no lines.
 */

const CHIEF = 1;
const LEAD = 2;
const WORKER = 3;
const TESTER = 4;
const LONER = 5;
const SIXTH = 6;

const chart: Chart = {
  seats: [
    { id: CHIEF, name: 'Chief' },
    { id: LEAD, name: 'Lead' },
    { id: WORKER, name: 'Worker' },
    { id: TESTER, name: 'Tester' },
    { id: LONER, name: 'Loner' },
    { id: SIXTH, name: 'Sixth' },
  ],
  lines: [
    { id: 11, fromSeatId: CHIEF, toSeatId: LEAD, kind: 'delegate' },
    { id: 12, fromSeatId: LEAD, toSeatId: WORKER, kind: 'delegate' },
    { id: 13, fromSeatId: TESTER, toSeatId: CHIEF, kind: 'consult' },
    { id: 14, fromSeatId: WORKER, toSeatId: SIXTH, kind: 'delegate' },
  ],
};

const delegate = (fromSeatId: number, toSeatId: number): LineCandidate => ({
  fromSeatId,
  toSeatId,
  kind: 'delegate',
});
const consult = (fromSeatId: number, toSeatId: number): LineCandidate => ({
  fromSeatId,
  toSeatId,
  kind: 'consult',
});

// [name (the bug it catches), line, the line it replaces, expected reason or null for allowed]
const cases: Array<[string, LineCandidate, number | undefined, LineRefusalReason | null]> = [
  ['a legal delegate line refused', delegate(LEAD, TESTER), undefined, null],
  [
    'a top-level seat refused a line to another top-level seat',
    delegate(LONER, CHIEF),
    undefined,
    null,
  ],
  [
    'a line from a seat not in the chart (or another user’s) drawn',
    delegate(99, LEAD),
    undefined,
    'unknownSeat',
  ],
  ['a line to a seat not in the chart drawn', delegate(CHIEF, 99), undefined, 'unknownSeat'],
  ['a delegate line to itself drawn', delegate(LEAD, LEAD), undefined, 'self'],
  ['a consult line to itself drawn', consult(LEAD, LEAD), undefined, 'self'],
  ['the same delegate line drawn twice', delegate(CHIEF, LEAD), undefined, 'duplicate'],
  ['the same consult line drawn twice', consult(TESTER, CHIEF), undefined, 'duplicate'],
  ['a consult line refused for its reverse existing', consult(CHIEF, TESTER), undefined, null],
  ['a consult line held to the direction rule', consult(SIXTH, CHIEF), undefined, null],
  [
    'a consult line refused beside a delegate line on the same pair',
    consult(CHIEF, LEAD),
    undefined,
    null,
  ],
  ['a consult line held to the one-parent rule', consult(LONER, WORKER), undefined, null],
  ['a delegate line back up its own parent line drawn', delegate(LEAD, CHIEF), undefined, 'upward'],
  [
    'a delegate line to a seat two levels up drawn (a loop)',
    delegate(WORKER, CHIEF),
    undefined,
    'loop',
  ],
  [
    'a delegate line onto a seat that already has a delegator refused (it replaces the old line)',
    delegate(LONER, WORKER),
    undefined,
    null,
  ],
  [
    'a delegate line onto a seat whose delegator is below the source refused (a seat moved up)',
    delegate(LEAD, SIXTH),
    undefined,
    null,
  ],
  [
    'upward let through because the target has a delegator that hides it',
    delegate(WORKER, LEAD),
    undefined,
    'upward',
  ],
  [
    'a loop let through because the target has a delegator that hides it',
    delegate(SIXTH, LEAD),
    undefined,
    'loop',
  ],
  ['a line refused as a duplicate of its own old self', delegate(LEAD, WORKER), 12, null],
  [
    'a line reversed in place refused as upward against its old self',
    delegate(LEAD, CHIEF),
    11,
    null,
  ],
];

describe('which lines the org chart allows', () => {
  test.each(cases)('%s', (_name, line, replacing, expected) => {
    expect(lineRefusal(chart, line, replacing)?.reason ?? null).toBe(expected);
  });

  // Bug caught: a refusal the editor shows that does not say which seats and why.
  test('says which seats a refusal is about, the loop with its path', () => {
    expect(lineRefusal(chart, delegate(SIXTH, LEAD))?.message).toBe(
      'This delegate line would make a loop: Lead is above Sixth (Lead → Worker → Sixth).',
    );
  });

  // Bug caught: a loop written into the table by hand hanging every later line check.
  test('ends its walk on a loop already in the data', () => {
    const looped: Chart = {
      seats: [...chart.seats],
      lines: [
        { id: 1, fromSeatId: CHIEF, toSeatId: LEAD, kind: 'delegate' },
        { id: 2, fromSeatId: LEAD, toSeatId: CHIEF, kind: 'delegate' },
      ],
    };
    expect(lineRefusal(looped, delegate(CHIEF, LONER))).toBeNull();
  });
});
