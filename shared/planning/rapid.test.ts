import { describe, expect, test } from 'bun:test';
import { entriesFor, ledgerEntries, similarPlans } from './ledger';
import {
  approachProblem,
  cardsProblem,
  commandProblem,
  commitProblem,
  measuresProblem,
  overlapProblem,
  spikesProblem,
} from './rapid';
import type { CardPlan, CommandAnswer, SpikePlan } from './rapid';

/*
 * The rapid operational answers' pure checks (High tier: validators whose miss commits a plan with a
 * dependency loop, two cards writing the same files at once, an unknown nobody spikes, or a
 * flagged plan nobody answered) and what the hub flags and lists with O1 and O2. The checks that
 * read the board, the workspace or the leader's messages are tested through the tools
 * (server/test/plan-tools.test.ts).
 */

const card = (key: string, extra: Partial<CardPlan> = {}): CardPlan => ({
  key,
  title: `Card ${key}`,
  owner: 1,
  outcome: 'done',
  touches: [{ path: `src/${key}` }],
  ...extra,
});

const spike = (key: string, covers: SpikePlan['covers']): SpikePlan => ({
  key,
  covers,
  title: 'spike',
  owner: 1,
  exitQuestions: ['Does it hold?'],
  predicted: 'yes',
  timeBoxMinutes: 30,
  fallback: 'park it',
});

const NO_CONTEXT = { spikeKeys: [], fired: [], hardToUndo: 0 };

describe('O9 cards', () => {
  // Bug caught: a dependency loop committed, which no card can ever start; two cards with no order
  // writing the same file in parallel; a dependency or spike wait on a key that is not there; a
  // spike nothing waits on; a fired parked entry left out of the scope; a card too big to finish; a
  // card marked high-risk for an R5 item that does not exist (off by one at either end).
  test.each([
    ['independent cards pass', [card('A'), card('B')], NO_CONTEXT, null],
    [
      'a loop through two cards is refused',
      [
        card('A', { dependsOn: [{ card: 'B', reason: 'output', why: 'x' }] }),
        card('B', { dependsOn: [{ card: 'A', reason: 'output', why: 'x' }] }),
      ],
      NO_CONTEXT,
      'loop',
    ],
    [
      'two cards on one folder with no order are refused',
      [
        card('A', { touches: [{ path: 'src/x' }] }),
        card('B', { touches: [{ path: 'src/x/y.ts' }] }),
      ],
      NO_CONTEXT,
      'both touch src/x',
    ],
    [
      'two cards on one file ordered through a third pass',
      [
        card('A', { touches: [{ path: 'src/x.ts' }] }),
        card('M', { dependsOn: [{ card: 'A', reason: 'output', why: 'x' }] }),
        card('B', {
          touches: [{ path: 'src/x.ts' }],
          dependsOn: [{ card: 'M', reason: 'output', why: 'x' }],
        }),
      ],
      NO_CONTEXT,
      null,
    ],
    [
      'a dependency on a key that is not a card is refused',
      [card('A', { dependsOn: [{ card: 'Z', reason: 'output', why: 'x' }] })],
      NO_CONTEXT,
      'not a card',
    ],
    [
      'a spike nothing waits on is refused',
      [card('A')],
      { spikeKeys: ['S1'], fired: [], hardToUndo: 0 },
      'blocks no card',
    ],
    [
      'a fired entry no card takes on is refused',
      [card('A')],
      { spikeKeys: [], fired: ['Old debt'], hardToUndo: 0 },
      'joins the scope',
    ],
    [
      'a card carrying out the last R5 item passes',
      [card('A', { hardToUndo: 2 })],
      { spikeKeys: [], fired: [], hardToUndo: 2 },
      null,
    ],
    [
      'a card naming an R5 item past the list is refused',
      [card('A', { hardToUndo: 3 })],
      { spikeKeys: [], fired: [], hardToUndo: 2 },
      'R5 names only 2',
    ],
    [
      'a card naming an R5 item when R5 names none is refused',
      [card('A', { hardToUndo: 1 })],
      NO_CONTEXT,
      'R5 names nothing hard to undo',
    ],
    [
      'a card touching more areas than the cap is refused',
      [card('A', { touches: Array.from({ length: 7 }, (_, i) => ({ path: `p${i}` })) })],
      NO_CONTEXT,
      'split it',
    ],
  ] as const)('%s', (_name, cards, context, expected) => {
    const problem = cardsProblem({ cards: [...cards] }, context);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toContain(expected);
  });
});

describe('the other rapid checks', () => {
  // Bug caught: an R6 unknown or unproven seam with no spike; one approach accepted for hard-to-undo
  // work; a plan with no measure of performance; a flagged plan left unanswered, or two plans
  // superseded where the record holds one.
  test.each([
    [
      'an unknown with no spike is refused',
      spikesProblem({ spikes: [spike('S1', { unknown: 1 })] }, { unknowns: 2, seams: [] }),
      'unknown 2 has no spike',
    ],
    [
      'an unproven seam with no spike is refused',
      spikesProblem({ spikes: [] }, { unknowns: 0, seams: ['schema'] }),
      '"schema" has no spike',
    ],
    [
      'one approach for hard-to-undo work is refused',
      approachProblem({ approaches: [{ name: 'a', tradeoffs: 't' }], pick: 'a', why: 'w' }, true),
      'at least two',
    ],
    [
      'one approach for easy work passes',
      approachProblem({ approaches: [{ name: 'a' }], pick: 'a', why: 'w' }, false),
      null,
    ],
    [
      'measures with no performance measure are refused',
      measuresProblem({ measures: [{ kind: 'effectiveness', text: 'it works' }] }),
      'performance',
    ],
    [
      'a flagged plan with no call is refused',
      overlapProblem({ calls: [{ planId: 1, call: 'none' }] }, [1, 2]),
      'missing: plan 2',
    ],
    [
      'two superseded plans are refused',
      overlapProblem(
        {
          calls: [
            { planId: 1, call: 'supersede' },
            { planId: 2, call: 'supersede' },
          ],
        },
        [1, 2],
      ),
      'at most one',
    ],
  ] as const)('%s', (_name, problem, expected) => {
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toContain(expected);
  });
});

describe('what O1 flags and O2 lists', () => {
  // Bug caught: a plan doing the same work not flagged, or an unrelated one flagged, so the leader
  // confirms noise; a ledger entry for a file inside an area missed, or one for another area listed.
  test('similar open plans are flagged and unrelated ones are not', () => {
    const flags = similarPlans('Build the planning engine so agents plan their own work', [
      { id: 1, title: 'Planning engine', body: 'Agents plan their own work through the engine' },
      { id: 2, title: 'Dark mode', body: 'Swap the colours of the settings page' },
    ]);
    expect(flags.map((flag) => flag.id)).toEqual([1]);
  });

  test('ledger entries naming an area are listed, others are not', () => {
    const entries = ledgerEntries(
      '# Parked\n\n## Batch writes\n\nIn server/modules/board/tasks.ts.\n\n## Lighting\n\nThe sun.\n\n## Board UI\n\nThe Task Board page.\n',
    );
    expect(
      entriesFor(entries, [{ path: 'server/modules/board' }, { system: 'task board' }]).map(
        (entry) => entry.heading,
      ),
    ).toEqual(['Batch writes', 'Board UI']);
  });
});

describe('the commit', () => {
  const FIRED = 'Batch card writes';
  // R6 with one unknown, O2 with one fired entry, O7 spiking the unknown, O9 with C1 waiting on the
  // spike and taking the entry and C2 depending on C1, and O10 checking both
  const standing = (changes: Record<string, unknown> = {}): Record<string, unknown> => ({
    R6: { items: [{ question: 'Does it scale?', searched: [{ where: 'code', what: 'x' }] }] },
    O2: { marks: [{ entry: FIRED, mark: 'fired' }] },
    O6: { seams: [{ seam: 'schema', proven: 'a test' }], sharedState: 'none' },
    O7: { spikes: [spike('S1', { unknown: 1 })] },
    O9: {
      cards: [
        card('C1', { waitsOn: ['S1'], fromParked: [FIRED] }),
        card('C2', { dependsOn: [{ card: 'C1', reason: 'output', why: 'x' }] }),
      ],
    },
    O10: {
      checks: [
        { card: 'C1', checks: ['a'] },
        { card: 'C2', checks: ['b'] },
      ],
    },
    ...changes,
  });

  // High tier. Bug caught: a plan committed from answers that no longer agree with each other (one
  // checked against answers that changed after it): a card with no acceptance check, a dependency
  // on a card that is not there (dropped, so the card starts early), a spike nothing waits on, a
  // fired parked entry nobody takes on, an unknown with no spike.
  test.each([
    ['answers that agree commit', standing(), null],
    [
      'a card O10 does not check refuses at O10',
      standing({ O10: { checks: [{ card: 'C1', checks: ['a'] }] } }),
      ['O10', 'Card C2 has no acceptance check'],
    ],
    [
      'a dependency on a card O9 no longer has refuses at O9',
      standing({
        O9: {
          cards: [
            card('C1', { waitsOn: ['S1'], fromParked: [FIRED] }),
            card('C2', { dependsOn: [{ card: 'C9', reason: 'output', why: 'x' }] }),
          ],
        },
      }),
      ['O9', 'depends on C9'],
    ],
    [
      'a spike no card waits on refuses at O9',
      standing({ O9: { cards: [card('C1', { fromParked: [FIRED] })] } }),
      ['O9', 'Spike S1 blocks no card'],
    ],
    [
      'a fired entry no card takes on refuses at O9',
      standing({ O9: { cards: [card('C1', { waitsOn: ['S1'] })] } }),
      ['O9', `"${FIRED}" joins the scope`],
    ],
    [
      'an unknown with no spike refuses at O7',
      standing({ O7: { spikes: [] } }),
      ['O7', 'R6 unknown 1 has no spike'],
    ],
  ] as const)('%s', (_name, answered, refused) => {
    const problem = commitProblem(answered);
    if (refused === null) expect(problem).toBeNull();
    else {
      expect(problem?.key).toBe(refused[0]);
      expect(problem?.why).toContain(refused[1]);
    }
  });
});

describe('O12 stop rules', () => {
  // Bug caught: stop rules that are both quoted and proposed, so which of them the leader set is
  // unknowable; none at all, so a plan commits with nothing that stops it; no reviewer.
  test.each([
    [
      'quoted rules pass',
      { stopRules: [{ quote: 'Stop and ask me' }], reviewers: ['the lead'] },
      null,
    ],
    [
      'proposed rules pass',
      { proposedStopRules: ['Stop at two failures'], reviewers: ['the lead'] },
      null,
    ],
    [
      'quoted and proposed together are refused',
      {
        stopRules: [{ quote: 'Stop and ask me' }],
        proposedStopRules: ['Stop at two failures'],
        reviewers: ['the lead'],
      },
      'not both',
    ],
    // Bug: quotes beside an empty proposal were filed as a blank proposal the lead confirmed, a plan with no stop rule (High tier).
    [
      'quoted beside an empty proposal is refused',
      { stopRules: [{ quote: 'Stop and ask me' }], proposedStopRules: [], reviewers: ['the lead'] },
      'not both',
    ],
    ['no stop rule is refused', { reviewers: ['the lead'] }, 'at least one stop rule'],
    [
      'an empty proposal is refused',
      { proposedStopRules: [], reviewers: ['the lead'] },
      'at least one stop rule',
    ],
    [
      'no reviewer is refused',
      { proposedStopRules: ['Stop at two failures'], reviewers: [] },
      'who reviews',
    ],
  ] satisfies Array<[string, CommandAnswer, string | null]>)('%s', (_name, answer, expected) => {
    const problem = commandProblem(answer);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toContain(expected);
  });
});
