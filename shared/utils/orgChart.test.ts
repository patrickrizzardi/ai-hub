import { describe, expect, test } from 'bun:test';
import { lineRefusal } from './orgChart';
import type { Chart, LineCandidate, LineRefusalReason } from './orgChart';

/*
 * The org chart's line rules (orgChart.ts), High tier (authorization: a delegate line is what lets
 * one agent dispatch another). One row per edge the rules have: the consult exemptions, a delegate
 * line onto a seat that already has a leader (allowed: it adds one), the loop rules with the target
 * holding a leader, a line being changed, and the levels, each a way the chart could let through a
 * loop or a line up the levels, or refuse a legal line.
 *
 * The chart: Chief → Lead → Worker → Sixth by delegate lines, Tester consulting Chief, and Loner
 * placed with no lines. The levels chart further down is Patrick's example, grown to seats with
 * several leaders.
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

const observe = (fromSeatId: number, toSeatId: number): LineCandidate => ({
  fromSeatId,
  toSeatId,
  kind: 'observe',
});

// [name (the bug it catches), line, the line it replaces, expected reason or null for allowed]
const cases: Array<[string, LineCandidate, number | undefined, LineRefusalReason | null]> = [
  ['a legal delegate line refused', delegate(TESTER, LEAD), undefined, null],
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
  ['a consult line held to the level rule', consult(LONER, WORKER), undefined, null],
  ['an observe line to itself drawn', observe(LEAD, LEAD), undefined, 'self'],
  ['an observe line held to the direction rule', observe(SIXTH, CHIEF), undefined, null],
  ['an observe line held to the level rule', observe(LONER, WORKER), undefined, null],
  [
    'an observe line refused beside a delegate line on the same pair',
    observe(CHIEF, LEAD),
    undefined,
    null,
  ],
  [
    'an observe line allowed where a consult line exists on the pair',
    observe(TESTER, CHIEF),
    undefined,
    null,
  ],
  ['a delegate line back up its own parent line drawn', delegate(LEAD, CHIEF), undefined, 'upward'],
  [
    'a delegate line to a seat two levels up drawn (a loop)',
    delegate(WORKER, CHIEF),
    undefined,
    'loop',
  ],
  [
    'a delegate line onto a seat that already has a leader refused (it adds a second leader)',
    delegate(LONER, WORKER),
    undefined,
    null,
  ],
  [
    'a second leader refused for already reaching the target down a longer chain',
    delegate(LEAD, SIXTH),
    undefined,
    null,
  ],
  [
    'upward let through because the target has a leader that hides it',
    delegate(WORKER, LEAD),
    undefined,
    'upward',
  ],
  [
    'a loop let through because the target has a leader that hides it',
    delegate(SIXTH, LEAD),
    undefined,
    'loop',
  ],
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
      'Lead already delegates down to Sixth, through Worker. A line back would make a loop.',
    );
  });

  // Bug caught: a loop written into the table by hand hanging every later line check, in the loop
  // walk or the level count.
  test('ends its walks on a loop already in the data', () => {
    const looped: Chart = {
      seats: [...chart.seats],
      lines: [
        { id: 1, fromSeatId: CHIEF, toSeatId: LEAD, kind: 'delegate' },
        { id: 2, fromSeatId: LEAD, toSeatId: CHIEF, kind: 'delegate' },
      ],
    };
    for (const line of [delegate(CHIEF, LONER), delegate(LONER, CHIEF), delegate(LONER, LEAD)]) {
      expect(() => lineRefusal(looped, line)).not.toThrow();
    }
  });
});

/*
 * Levels: A1 → A2 → Worker and B1 → B2 → B3 (Patrick's example, B3 added as a level-3 seat). T has
 * two leaders, A2 (level 2) and C4 (the end of C1 → C2 → C3 → C4, level 4), so T is level 5 by its
 * longest chain; C1 also leads T directly, a second and shorter way down. E (under C4) is level 5,
 * F (under C3) level 4, and U, under T, level 6.
 */
const [A1, A2, WK, B1, B2, B3] = [21, 22, 23, 24, 25, 26];
const [C1, C2, C3, C4, T, E, F, U, ALONE] = [31, 32, 33, 34, 35, 36, 37, 38, 39];
const B2_TO_B3 = 104;

const levels: Chart = {
  seats: [
    ...(
      [
        [A1, 'A1'],
        [A2, 'A2'],
        [WK, 'Worker'],
        [B1, 'B1'],
        [B2, 'B2'],
        [B3, 'B3'],
        [C1, 'C1'],
        [C2, 'C2'],
        [C3, 'C3'],
        [C4, 'C4'],
        [T, 'T'],
        [E, 'E'],
        [F, 'F'],
        [U, 'U'],
        [ALONE, 'Alone'],
      ] as const
    ).map(([id, name]) => ({ id, name })),
  ],
  lines: (
    [
      [101, A1, A2],
      [102, A2, WK],
      [103, B1, B2],
      [B2_TO_B3, B2, B3],
      [105, C1, C2],
      [106, C2, C3],
      [107, C3, C4],
      [108, C4, T],
      [109, A2, T],
      [110, C4, E],
      [111, C3, F],
      [112, T, U],
      [113, C1, T],
    ] as const
  ).map(([id, fromSeatId, toSeatId]) => ({ id, fromSeatId, toSeatId, kind: 'delegate' as const })),
};

// [name (the bug it catches), line, the line being changed, expected reason or null for allowed]
const levelCases: Array<[string, LineCandidate, number | undefined, LineRefusalReason | null]> = [
  ['a level-3 seat let lead a level-1 seat in another chain', delegate(WK, B1), undefined, 'level'],
  ['a level-3 seat let lead a level-2 seat', delegate(WK, B2), undefined, 'level'],
  ['a seat let lead a seat at its own level', delegate(A2, B2), undefined, 'level'],
  ['a level-2 seat refused a level-3 seat in another chain', delegate(A2, B3), undefined, null],
  [
    'two seats with no leader refused a line (the level-1 exception)',
    delegate(A1, B1),
    undefined,
    null,
  ],
  ['a second leader refused on a level-2 seat from level 1', delegate(A1, B2), undefined, null],
  ['the exception applied to a source that has a leader', delegate(A2, B1), undefined, 'level'],
  // Bug: a seat placed with no lines (level 1) cannot go under any lead above level 1, so a chart can
  // only be built from the bottom up. Tier: High (state logic).
  ['a level-3 seat let lead a new seat on its own', delegate(WK, ALONE), undefined, null],
  ['a level-2 seat let lead a new seat on its own', delegate(A2, ALONE), undefined, null],
  ['a seat on its own let lead a level-2 seat', delegate(ALONE, B2), undefined, null],
  [
    'a level-4 seat refused a level-5 seat (a level read off the shorter chain)',
    delegate(F, T),
    undefined,
    null,
  ],
  [
    'a level-5 seat let lead a level-5 seat (a level read off the shorter chain)',
    delegate(E, T),
    undefined,
    'level',
  ],
  [
    'a loop of three through a seat with two leaders let through',
    delegate(U, A2),
    undefined,
    'loop',
  ],
  ['a direct back edge not reported as upward', delegate(T, A2), undefined, 'upward'],
  ['upward lost to loop where a longer chain also runs down', delegate(T, C1), undefined, 'upward'],
  ['a PATCH refused for its own old edge in the levels', delegate(B3, A2), B2_TO_B3, null],
  [
    'a line left out of the levels when nothing is being changed',
    delegate(B3, A2),
    undefined,
    'level',
  ],
];

describe('which delegate lines the levels allow', () => {
  test.each(levelCases)('%s', (_name, line, changing, expected) => {
    expect(lineRefusal(levels, line, changing)?.reason ?? null).toBe(expected);
  });

  // Bug caught: a loop message naming a longer chain than the shortest, the wrong seats between,
  // or a list joined wrong; a level message reading a level off the shorter chain.
  test('names one shortest chain, and the levels by the longest', () => {
    const message = (line: LineCandidate): string | undefined => lineRefusal(levels, line)?.message;
    expect(message(delegate(U, C1))).toBe(
      'C1 already delegates down to U, through T. A line back would make a loop.',
    );
    expect(message(delegate(U, C3))).toBe(
      'C3 already delegates down to U, through C4 and T. A line back would make a loop.',
    );
    expect(message(delegate(U, C2))).toBe(
      'C2 already delegates down to U, through C3, C4 and T. A line back would make a loop.',
    );
    expect(message(delegate(E, T))).toBe(
      'T sits at level 5, the same as or higher than E at level 5. A seat can lead only seats below its own level.',
    );
    expect(message(delegate(WK, B1))).toBe(
      'B1 sits at level 1, the same as or higher than Worker at level 3. A seat can lead only seats below its own level.',
    );
  });
});
