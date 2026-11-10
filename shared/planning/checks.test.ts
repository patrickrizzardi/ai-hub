import { describe, expect, test } from 'bun:test';
import { objectiveProblem, unknownsProblem } from './checks';
import { routeOf } from './route';
import * as v from 'valibot';
import {
  ApprovalsAnswerSchema,
  approvalsProblem,
  CellsAnswerSchema,
  cellsProblem,
  costProblem,
  DecisionRuleAnswerSchema,
  pastRoundCap,
  RoundCardsAnswerSchema,
  roundCardsProblem,
} from './experiment';
import type { ParentFacts } from './experiment';
import {
  ConstraintsAnswerSchema,
  constraintsProblem,
  CopyId,
  DriversAnswerSchema,
  driversProblem,
  EvidenceAnswerSchema,
  evidenceProblem,
  GoalIntentAnswerSchema,
  goalIntentProblem,
  LinesAnswerSchema,
  linesProblem,
  Money,
  MONEY_MAX,
  ObjectiveMeasuresAnswerSchema,
  objectiveProblem as goalObjectiveProblem,
  PositioningAnswerSchema,
  positioningProblem,
} from './strategic';

/*
 * The routing answers' pure checks and the route rule (High tier: validators an agent's lazy answer
 * must not pass, and the rule that decides whether work gets a plan at all). The checks that read
 * the owner's messages or a workspace are tested through the tools (server/test/plan-tools.test.ts).
 */

describe('checks', () => {
  const exit = (does: string) => ({
    youCanNow: 'read the board',
    exitTest: { who: 'the owner', does },
  });

  // Bug caught: an unknown with nothing searched passing, so a spike is planned for an answer that
  // already exists; "none" passing with no evidence that nothing is unknown (the decoy run let a real
  // unknown through that way); a statement passing as a question; an exit test with no action passing; an
  // answer with both or neither of its alternatives passing.
  test.each([
    [
      'an unknown with a search passes',
      unknownsProblem({
        items: [{ question: 'Does it scale?', searched: [{ where: 'docs', what: 'scaling' }] }],
      }),
      null,
    ],
    [
      'an unknown with no search is refused',
      unknownsProblem({ items: [{ question: 'Does it scale?', searched: [] }] }),
      'names no search',
    ],
    [
      'an unknown that is not a question is refused',
      unknownsProblem({
        items: [{ question: 'It may not scale', searched: [{ where: 'code', what: 'x' }] }],
      }),
      'not a question',
    ],
    ['an empty unknowns list is not none', unknownsProblem({ items: [] }), 'not none'],
    ['none with no search is refused', unknownsProblem({ none: true }), 'names no search'],
    [
      'none with an empty search is refused',
      unknownsProblem({ none: true, searched: [] }),
      'names no search',
    ],
    [
      'none with a search passes',
      unknownsProblem({
        none: true,
        searched: [{ where: 'code', what: 'every caller of the writer' }],
      }),
      null,
    ],
    [
      'none and items together are refused',
      unknownsProblem({ none: true, items: [] }),
      'exactly one',
    ],
    [
      'an exit test naming an action passes',
      objectiveProblem({ deliverables: [exit('opens the board and sees the card')] }),
      null,
    ],
    [
      'an exit test with no action is refused',
      objectiveProblem({ deliverables: [exit('it works')] }),
      'does not name an action',
    ],
    ['an objective with neither field is refused', objectiveProblem({}), 'exactly one'],
  ] as const)('%s', (_name, problem, expected) => {
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toContain(expected);
  });
});

describe('the route', () => {
  const one = { youCanNow: 'x', exitTest: { who: 'w', does: 'does a thing' } };
  const base = {
    R1: { kind: 'build' },
    R2: { deliverables: [one] },
    R4: { areas: [{ system: 'board' }], agents: 1 },
    R5: { none: true },
    R6: { none: true },
  };
  const unknown = { items: [{ question: 'q?', searched: [{ where: 'docs', what: 'x' }] }] };
  const data = { items: [{ what: 'rewrites rows', kind: 'data' }] };
  const areas = (n: number) => ({
    areas: Array.from({ length: n }, (_, i) => ({ system: `s${i}` })),
    agents: 1,
  });

  // Bug caught: work that needs a plan routed to a bare card (an unknown, a second area or agent,
  // anything hard to undo); small work forced through a plan; large hard-to-undo work, several
  // deliverables or an unclear problem not routed to the styles the decisions doc names; a
  // non-build kind planned as a build.
  test.each([
    ['one area, one agent, nothing open: a card', {}, 'card', true],
    ['an unknown: rapid', { R6: unknown }, 'rapid', true],
    ['a second agent: rapid', { R4: { areas: [{ system: 'b' }], agents: 2 } }, 'rapid', true],
    ['hard to undo but small: rapid', { R5: data }, 'rapid', true],
    ['large but easy to undo: rapid', { R4: areas(6) }, 'rapid', true],
    ['large and hard to undo: mdmp', { R4: areas(6), R5: data }, 'mdmp', false],
    ['several deliverables: strategic', { R2: { deliverables: [one, one] } }, 'strategic', false],
    ['an unclear problem: strategic', { R2: { unclear: 'who hurts?' } }, 'strategic', false],
    [
      'a question with an unknown: research',
      { R1: { kind: 'question' }, R6: unknown },
      'research',
      false,
    ],
    // Bug caught (the goal route's regression guard): adding the goal kind moved an existing kind
    // or the decoy jobs off the routes they took before it. Decoy A, "overhaul every page for
    // mobile", is a build with one spiked unknown over a few areas; decoy B, "add createdAt and
    // updatedAt to every table", is additive (R5 none) across many areas.
    ['decoy A, mobile overhaul: rapid', { R4: areas(3), R6: unknown }, 'rapid', true],
    ['decoy B, additive columns everywhere: rapid', { R4: areas(12) }, 'rapid', true],
    ['a campaign: marketing', { R1: { kind: 'campaign' }, R6: unknown }, 'marketing', false],
    ['a simulation: simulation', { R1: { kind: 'simulate' }, R6: unknown }, 'simulation', false],
    ['a goal: the strategic sequence', { R1: { kind: 'goal' } }, 'goal', true],
    [
      'a goal stated as unclear still: the strategic sequence',
      { R1: { kind: 'goal' }, R2: { unclear: 'which channel?' } },
      'goal',
      true,
    ],
  ] as const)('%s', (_name, change, route, built) => {
    expect(routeOf({ ...base, ...change })).toMatchObject({ route, built });
  });

  test('a missing routing answer routes nowhere yet', () => {
    expect(routeOf({ ...base, R6: undefined })).toBeNull();
  });
});

/*
 * The strategic and experiment answers' pure checks (High tier: money against the cap the owner gave
 * the plan, dates, and the order a round's cards run in, where a miss spends past the cap or runs a
 * cell before its measurement or approvals).
 */
describe('the spend cap a strategic plan states (S2)', () => {
  const answer = (cap: object, extra: object = {}) =>
    v.parse(ConstraintsAnswerSchema, {
      spendCap: {
        quote: 'up to 500 a month',
        amount: 500,
        currency: 'USD',
        period: 'month',
        ...cap,
      },
      channels: ['email'],
      approvalGates: [],
      pauseAuthority: { who: 'the owner', within: '1 hour' },
      ...extra,
    });
  // Bug caught: a cap the planner set itself, with neither the owner's words nor a proposal for
  // their approval, or with both; no paid spend made hard to say (currency and period demanded for
  // 0); a cap above 0 with no currency, so a round's cost is compared with nothing; committed spend
  // over the cap let through, at 1/100 precision.
  test.each([
    ['quoted', answer({}), null],
    ['proposed', answer({ quote: undefined, proposal: 'a month of email tests' }), null],
    ['neither quoted nor proposed', answer({ quote: undefined }), 'exactly one'],
    ['both quoted and proposed', answer({ proposal: 'x' }), 'exactly one'],
    [
      'no paid spend',
      v.parse(ConstraintsAnswerSchema, {
        ...answer({}),
        spendCap: { quote: 'no paid spend', amount: 0 },
      }),
      null,
    ],
    ['above 0 with no currency', answer({ currency: undefined }), 'currency and period'],
    ['committed exactly at the cap', answer({ amount: 100, committed: 100 }), null],
    ['committed over the cap', answer({ amount: 100, committed: 100.01 }), 'committed'],
    ['no channel', answer({}, { channels: [] }), 'at least one allowed channel'],
    ['a channel twice', answer({}, { channels: ['Email', 'email'] }), 'named twice'],
    [
      'two gates of one scope',
      answer(
        {},
        {
          approvalGates: [
            { scope: 'copy', approver: 'a', leadTimeDays: 1, proof: 'p' },
            { scope: 'copy', approver: 'b', leadTimeDays: 2, proof: 'p' },
          ],
        },
      ),
      'scope copy',
    ],
  ] as const)('%s', (_name, given, why) => {
    const problem = constraintsProblem(given);
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toContain(why);
  });

  // Bug caught: an amount with a third decimal, or a negative one, stored as the cap.
  test.each([[-1], [0.001], [MONEY_MAX + 1]])('the shape refuses %p', (amount) => {
    expect(v.safeParse(Money, amount).success).toBe(false);
  });
});

describe('the strategic answers (S1, S3 to S7)', () => {
  const today = '2026-11-10';
  // Bug caught: a goal dated today or earlier accepted; both a quote and a proposal accepted.
  test.each([
    [
      {
        quote: 'reach a thousand users',
        target: { number: 1000, unit: 'users', by: '2026-11-11' },
      },
      null,
    ],
    [
      { quote: 'reach a thousand users', target: { number: 1000, unit: 'users', by: today } },
      'not after today',
    ],
    [
      { quote: 'a b c', proposal: 'x', target: { number: 1, unit: 'u', by: '2027-01-01' } },
      'exactly one',
    ],
  ] as const)('S1 %j', (given, why) => {
    const problem = goalIntentProblem(v.parse(GoalIntentAnswerSchema, given), today);
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toContain(why);
  });

  const evidence = (extra: object = {}) =>
    v.parse(EvidenceAnswerSchema, {
      ownData: { status: 'no' },
      factSheet: { none: 'not written yet' },
      lessons: [],
      ...extra,
    });
  const ref = {
    ref: 'data/users.csv',
    date: '2026-11-01',
    confidence: 'high',
    expires: '2027-02-01',
  };
  // Bug caught: own data claimed with no reference (or a reference for none), a reference from the
  // future or expiring before it was taken, a fact sheet that is both or neither, a shown lesson
  // left unmarked or one marked that was never shown.
  test.each([
    ['none, no lessons', evidence(), [], null],
    ['partial with its ref', evidence({ ownData: { status: 'partial', ref } }), [], null],
    ['yes without a ref', evidence({ ownData: { status: 'yes' } }), [], 'needs ref'],
    ['no with a ref', evidence({ ownData: { status: 'no', ref } }), [], 'takes no ref'],
    [
      'a ref from tomorrow',
      evidence({ ownData: { status: 'yes', ref: { ...ref, date: '2026-11-11' } } }),
      [],
      'after today',
    ],
    [
      'expiring on its own date',
      evidence({ ownData: { status: 'yes', ref: { ...ref, expires: ref.date } } }),
      [],
      'expires after',
    ],
    [
      'a fact sheet both ways',
      evidence({ factSheet: { none: 'x', ref: { ref: 'a', date: today, confidence: 'low' } } }),
      [],
      'exactly one',
    ],
    ['a shown lesson unmarked', evidence(), [4], 'missing: lesson 4'],
    [
      'a lesson never shown',
      evidence({ lessons: [{ lessonId: 9, mark: 'consulted' }] }),
      [],
      'was not shown',
    ],
    [
      'every shown lesson marked',
      evidence({ lessons: [{ lessonId: 4, mark: 'notApplicable' }] }),
      [4],
      null,
    ],
  ] as const)('S3 %s', (_name, given, shown, why) => {
    const problem = evidenceProblem(given, shown, today);
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toContain(why);
  });

  // Bug caught: a drive that names an unknown with no question, or a constraint with none given.
  test.each([
    [{ drive: 'unknown', unknown: 'Which channel converts?' }, null],
    [{ drive: 'unknown', unknown: 'Which channel converts' }, 'question mark'],
    [{ drive: 'both', unknown: 'Which?' }, 'needs constraint'],
    [
      { drive: 'constraint', constraint: { area: 'activation', why: 'w' }, unknown: 'x?' },
      'takes no unknown',
    ],
  ] as const)('S4 %j', (given, why) => {
    const problem = driversProblem(v.parse(DriversAnswerSchema, given));
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toContain(why);
  });

  const objective = (extra: object = {}, measure: object = {}) =>
    v.parse(ObjectiveMeasuresAnswerSchema, {
      objective: { kind: 'learn', text: 'learn which channel converts' },
      guardrails: [{ text: 'cost per signup', limit: 'under 20 USD' }],
      effectiveness: [
        {
          text: 'signups',
          baseline: { setByRound1: true },
          target: { min: 80, max: 120 },
          by: '2027-01-31',
          source: 'the app',
          ...measure,
        },
      ],
      performance: [{ text: 'rounds run', source: 'the board' }],
      ...extra,
    });
  const facts = { drive: 'unknown' as const, goalBy: '2027-03-31', today };
  // Bug caught: an objective that does not follow S4, a plan with no guardrail or no measure of
  // either kind, a range upside down, a measure dated past the goal or in the past.
  test.each([
    ['learning an unknown', objective(), facts, null],
    [
      'moving with only an unknown',
      objective({ objective: { kind: 'move', text: 'x' } }),
      facts,
      'kind learn',
    ],
    ['no guardrail', objective({ guardrails: [] }), facts, 'guardrail'],
    ['no performance', objective({ performance: [] }), facts, 'performance'],
    [
      'a range upside down',
      objective({}, { target: { min: 5, max: 4 } }),
      facts,
      'min is not above max',
    ],
    ['a range equal at both ends', objective({}, { target: { min: 5, max: 5 } }), facts, null],
    [
      'a value and a range',
      objective({}, { target: { value: 3, min: 1, max: 4 } }),
      facts,
      'target with value',
    ],
    ['dated after the goal', objective({}, { by: '2027-04-01' }), facts, "after the goal's"],
    ['dated on the goal', objective({}, { by: '2027-03-31' }), facts, null],
    [
      'two baselines',
      objective({}, { baseline: { value: 4, setByRound1: true } }),
      facts,
      'baseline',
    ],
  ] as const)('S5 %s', (_name, given, context, why) => {
    const problem = goalObjectiveProblem(given, context);
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toContain(why);
  });

  // Bug caught: published words passed inline as a copy id; a proof citing evidence S3 never named.
  test('S6 takes copy by id only, and traces each proof to S3', () => {
    expect(v.safeParse(CopyId, 'Sign up today and save').success).toBe(false);
    const positioning = v.parse(PositioningAnswerSchema, {
      statement: 's',
      messages: [{ segment: 'founders', copyId: 'copy/one', proof: [{ source: 'factSheet' }] }],
    });
    expect(positioningProblem(positioning, evidence())).toContain('fact sheet');
    expect(
      positioningProblem(
        positioning,
        evidence({ factSheet: { ref: { ref: 'a', date: today, confidence: 'low' } } }),
      ),
    ).toBeNull();
  });

  const line = (key: string, after: Array<string> = [], childType = 'experiment') => ({
    key,
    goal: 'g',
    childType,
    after,
    entry: 'e',
    exit: ['x'],
    stopRule: { when: 'w', loopsTo: 'S4' },
    owner: 1,
  });
  const lines = (given: Array<object>, reviewBy = '2027-01-01') =>
    v.parse(LinesAnswerSchema, { lines: given, notYet: [], reviewBy });
  const context = { childTypes: ['rapid', 'experiment'], today };
  // Bug caught: a child type the hub cannot plan, lines that loop through their after lists (so no
  // child can ever start), a line after one that does not exist, a review date already past.
  test.each([
    ['parallel lines', lines([line('L1'), line('L2')]), null],
    ['one after another', lines([line('L1'), line('L2', ['L1'])]), null],
    ['a program child', lines([line('L1', [], 'program')]), 'not a style the hub plans'],
    ['a loop', lines([line('L1', ['L2']), line('L2', ['L1'])]), 'loop'],
    ['after a missing line', lines([line('L1', ['L9'])]), 'not a line'],
    ['reviewed today', lines([line('L1')], today), 'review date'],
  ] as const)('S7 %s', (_name, given, why) => {
    const problem = linesProblem(given, context);
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toContain(why);
  });
});

describe('an experiment round (E2, E4 to E6)', () => {
  const parent: ParentFacts = {
    channels: ['Email', 'search'],
    segments: ['founders'],
    gates: [
      { scope: 'copy', approver: 'the owner', leadTimeDays: 2, proof: 'approved card' },
      { scope: 'spend', approver: 'the owner', leadTimeDays: 1, proof: 'approved card' },
    ],
    cap: { amount: 300, currency: 'USD' },
    committed: 100,
  };
  const cell = (key: string, channel = 'email') => ({
    key,
    segment: 'Founders',
    copyId: `copy/${key}`,
    channel,
  });

  // Bug caught: a cell on a channel the parent never allowed, or a segment it never positioned; two
  // identical cells; a sample both minimum and directional.
  test.each([
    [{ cells: [cell('A'), cell('B', 'search')], windowDays: 14, sample: { min: 100 } }, null],
    [{ cells: [cell('A', 'tv')], windowDays: 14, sample: { directional: true } }, 'channel'],
    [
      { cells: [{ ...cell('A'), segment: 'students' }], windowDays: 14, sample: { min: 1 } },
      'segment',
    ],
    [
      { cells: [cell('A'), { ...cell('A'), key: 'B' }], windowDays: 14, sample: { min: 1 } },
      'same segment',
    ],
    [{ cells: [cell('A')], windowDays: 14, sample: { min: 1, directional: true } }, 'exactly one'],
  ] as const)('E2 %j', (given, why) => {
    const problem = cellsProblem(v.parse(CellsAnswerSchema, given), parent);
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toContain(why);
  });

  const rule = (amount: number, currency = 'USD') =>
    v.parse(DecisionRuleAnswerSchema, {
      promote: 'p',
      iterate: 'i',
      stop: 's',
      roundCap: 3,
      cost: { amount, currency },
    });
  const noSpend: ParentFacts = { ...parent, cap: { amount: 0, currency: null }, committed: 0 };
  // Bug caught: a round whose cost, with what the parent committed, passes the parent's cap; a
  // round exactly at the cap refused; a cost in another currency summed as if it were the cap's; a
  // paid round under a parent with no paid spend, or a free one refused there for its currency.
  test.each([
    ['under the cap', rule(150), parent, null],
    ['exactly at the cap', rule(200), parent, null],
    ['one cent over', rule(200.01), parent, 'over the parent'],
    ['another currency', rule(1, 'EUR'), parent, 'currency'],
    ['free under no paid spend', rule(0, 'EUR'), noSpend, null],
    ['one cent under no paid spend', rule(0.01), noSpend, 'no paid spend'],
  ] as const)('E4 cost %s', (_name, given, facts, why) => {
    const problem = costProblem(given, facts);
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toContain(why);
  });

  // Bug caught: the round cap's edge off by one, so the owner is asked a round early or a round late.
  test.each([
    [1, 1, false],
    [3, 3, false],
    [4, 3, true],
  ] as const)('round %i of a cap of %i waits on the owner: %p', (round, cap, past) => {
    expect(pastRoundCap(round, cap)).toBe(past);
  });

  const approvals = [{ key: 'AP1', scope: 'copy', cells: ['A', 'B'], owner: 1 }];
  // Bug caught: a cell left with no copy approval, so it publishes before the parent's gate; an
  // approval for a gate the parent does not have.
  test.each([
    [approvals, null],
    [[{ ...approvals[0], cells: ['A'] }], 'Cell B has no copy approval'],
    [[...approvals, { key: 'AP2', scope: 'legal', cells: ['A'], owner: 1 }], 'not a gate'],
  ] as const)('E5 %j', (given, why) => {
    const problem = approvalsProblem(v.parse(ApprovalsAnswerSchema, { approvals: given }), {
      cells: ['A', 'B'],
      parent,
    });
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toContain(why);
  });

  const card = (key: string, role: string, dependsOn: Array<string>, extra: object = {}) => ({
    key,
    role,
    title: key,
    owner: 1,
    done: ['d'],
    dependsOn,
    ...extra,
  });
  const round = (overrides: Record<string, Array<string>> = {}) =>
    v.parse(RoundCardsAnswerSchema, {
      cards: [
        card('M', 'setup', overrides['M'] ?? []),
        card('CA', 'cell', overrides['CA'] ?? ['M', 'AP1'], { cell: 'A' }),
        card('CB', 'cell', overrides['CB'] ?? ['M', 'AP1'], { cell: 'B' }),
        card('R', 'readout', overrides['R'] ?? ['CA', 'CB']),
        card('D', 'decision', overrides['D'] ?? ['R']),
      ],
    });
  // Bug caught: a cell card that runs before its measurement-setup card or its approvals, a readout
  // that misses a cell, a decision that does not follow the readout, cells that wait on each other
  // in a loop; each would run the round out of order.
  test.each([
    ['in order', round(), null],
    ['a cell before its setup', round({ CA: ['AP1'] }), 'does not wait on the setup card'],
    ['a cell before its approval', round({ CB: ['M'] }), 'does not wait on approval AP1'],
    ['a setup after a cell', round({ M: ['CA'] }), 'set up first'],
    ['a readout missing a cell', round({ R: ['CA'] }), 'reads every cell'],
    ['a decision before the readout', round({ D: [] }), 'follows the readout'],
    ['cells in a loop', round({ CA: ['M', 'AP1', 'CB'], CB: ['M', 'AP1', 'CA'] }), 'loop'],
  ] as const)('E6 %s', (_name, given, why) => {
    const problem = roundCardsProblem(given, { cells: ['A', 'B'], approvals });
    if (why === null) expect(problem).toBeNull();
    else expect(problem).toContain(why);
  });
});
