import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { ObjectiveAnswerSchema, SENTENCE_TEXT_MAX, SHORT_TEXT_MAX } from './answers';
import { docCandidates, DocsAnswerSchema, docsCriteria, docsProblem } from './docs';
import { parkedCardsFor, parkedLabel, similarPlans } from './ledger';
import {
  acceptanceProblem,
  AcceptanceAnswerSchema,
  CardsAnswerSchema,
  cardsProblem,
  commitProblem,
  FoundationAnswerSchema,
  measuresProblem,
  overlapProblem,
  SpikesAnswerSchema,
  spikesProblem,
} from './rapid';
import type { CardPlan, SpikePlan } from './rapid';
import { approachProblem } from './checkpoint';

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
      'two cards citing lines of one file with no order are refused (bug: a recon citation (path:start-end) read as a different file, so two cards citing lines of one file passed unordered, or a backward range stored as a link a worker cannot read)',
      [
        card('A', { touches: [{ path: 'src/x.ts:1-10' }] }),
        card('B', { touches: [{ path: 'src/x.ts:50-60' }] }),
      ],
      NO_CONTEXT,
      'both touch src/x.ts',
    ],
    [
      'a citation whose range runs backward is refused',
      [card('A', { touches: [{ path: 'src/x.ts:30-12' }] })],
      NO_CONTEXT,
      'a line range runs from line 1 or later',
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
  ] as const)(
    'High: %s (bug: a dependency loop committed, which no card can ever start; two cards with no order writing the same file in parallel; a dependency or spike wait on a key that is not there; a spike nothing waits on; a fired parked entry left out of the scope; a card too big to finish; a card marked high-risk for an R5 item that does not exist (off by one at either end))',
    (_name, cards, context, expected) => {
      const problem = cardsProblem({ cards: [...cards] }, context);
      if (expected === null) expect(problem).toBeNull();
      else expect(problem).toContain(expected);
    },
  );
});

const SESSION = '11111111-1111-4111-8111-111111111111';
const EVIDENCE = 'a'.repeat(40);
const ranBefore = (extra: object = {}) => ({
  ranBefore: { sessionIds: [SESSION], evidence: EVIDENCE, ...extra },
});

describe('O9 ranBefore cards', () => {
  test('High: takes a session list and a sha, and nothing else (bug: a ranBefore entry with no session or a malformed sha stored, so the commit reads run records for nothing; a finished card that waits on a spike or depends on work that has not run, which would be finished before what it needs)', () => {
    const parse = (value: object) => v.safeParse(CardsAnswerSchema, { cards: [card('C1', value)] });
    expect(parse(ranBefore()).success).toBe(true);
    expect(parse(ranBefore({ sessionIds: [] })).success).toBe(false);
    expect(parse(ranBefore({ sessionIds: Array(51).fill(SESSION) })).success).toBe(false);
    expect(parse(ranBefore({ sessionIds: ['not-a-uuid'] })).success).toBe(false);
    expect(parse(ranBefore({ evidence: 'main' })).success).toBe(false);
    expect(parse(ranBefore({ evidence: 'abc12' })).success).toBe(false);
    expect(parse(ranBefore({ at: '2026-01-01' })).success).toBe(false);
    expect(parse(ranBefore({ evidence: 'abc1234' })).success).toBe(true);
  });

  test('names each session once, waits on no spike and depends only on ranBefore cards', () => {
    const on = () => ({ card: 'C1', reason: 'output' as const, why: 'needs it' });
    const context = { ...NO_CONTEXT, spikeKeys: ['S1'] };
    expect(
      cardsProblem(
        { cards: [card('C1', ranBefore({ sessionIds: [SESSION, SESSION] }))] },
        NO_CONTEXT,
      ),
    ).toContain(`names session ${SESSION} twice`);
    expect(
      cardsProblem({ cards: [card('C1', { ...ranBefore(), waitsOn: ['S1'] })] }, context),
    ).toContain('cannot wait on spike S1');
    // a card that did not run before may depend on a ranBefore card, and the reverse is refused
    expect(
      cardsProblem(
        { cards: [card('C1', ranBefore()), card('C2', { dependsOn: [on()] })] },
        NO_CONTEXT,
      ),
    ).toBeNull();
    expect(
      cardsProblem(
        {
          cards: [
            card('C1', { dependsOn: [{ card: 'C2', reason: 'output', why: 'needs it' }] }),
            card('C2', ranBefore({})),
          ],
        },
        NO_CONTEXT,
      ),
    ).toBeNull();
    expect(
      cardsProblem(
        {
          cards: [
            card('C1', {}),
            card('C2', { ...ranBefore(), dependsOn: [{ card: 'C1', reason: 'output', why: 'x' }] }),
          ],
        },
        NO_CONTEXT,
      ),
    ).toContain('depends on C1, which did not');
    expect(
      cardsProblem(
        {
          cards: [card('C1', ranBefore()), card('C2', { ...ranBefore(), dependsOn: [on()] })],
        },
        NO_CONTEXT,
      ),
    ).toBeNull();
  });
});

describe('O10 claims', () => {
  const claims = [{ criterion: 'bun run test C1', evidence: 'server/test/c1.test.ts: 3 pass' }];
  const answer = (entries: Array<object>) =>
    v.parse(AcceptanceAnswerSchema, {
      checks: entries.map((entry) => ({ checks: ['bun run test C1'], ...entry })),
    });
  test('High: requires claims on a ranBefore card and on no other (bug: a finished card committed with no claims, so its verifiers and its leader have nothing to check; claims on a card that did not run, silently dropped)', () => {
    expect(acceptanceProblem(answer([{ card: 'C1' }]), ['C1'], ['C1'])).toContain(
      'ran before the plan, so finishing it needs claims',
    );
    expect(acceptanceProblem(answer([{ card: 'C1', claims: [] }]), ['C1'], ['C1'])).toContain(
      'needs claims',
    );
    expect(acceptanceProblem(answer([{ card: 'C1', claims }]), ['C1'], ['C1'])).toBeNull();
    expect(acceptanceProblem(answer([{ card: 'C1', claims }]), ['C1'])).toContain(
      'takes no claims',
    );
    expect(acceptanceProblem(answer([{ card: 'C1' }]), ['C1'])).toBeNull();
  });

  test('refuses a claim with no evidence', () => {
    const bad = (claim: object) =>
      v.safeParse(AcceptanceAnswerSchema, {
        checks: [{ card: 'C1', checks: ['x'], claims: [claim] }],
      }).success;
    expect(bad({ criterion: 'x', evidence: '' })).toBe(false);
    expect(bad({ criterion: 'x', evidence: 'a test' })).toBe(true);
  });
});

describe('the other rapid checks', () => {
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
      'one approach is refused: the owner picks between at least two',
      approachProblem({ approaches: [{ name: 'a', tradeoffs: 't' }], recommend: 'a', why: 'w' }),
      'at least two',
    ],
    [
      'an approach with no tradeoffs is refused',
      approachProblem({
        approaches: [{ name: 'a', tradeoffs: 't' }, { name: 'b' }],
        recommend: 'a',
        why: 'w',
      }),
      '"b" needs its tradeoffs',
    ],
    [
      'two approaches with tradeoffs and a recommendation among them pass',
      approachProblem({
        approaches: [
          { name: 'a', tradeoffs: 't' },
          { name: 'b', tradeoffs: 'u' },
        ],
        recommend: 'b',
        why: 'w',
      }),
      null,
    ],
    [
      'an unknown cut with why stands without a spike',
      spikesProblem(
        { spikes: [], cut: [{ unknown: 1, why: 'the owner knows' }] },
        { unknowns: 1, seams: [] },
      ),
      null,
    ],
    [
      'an unknown both spiked and cut is refused',
      spikesProblem(
        { spikes: [spike('S1', { unknown: 1 })], cut: [{ unknown: 1, why: 'w' }] },
        { unknowns: 1, seams: [] },
      ),
      'both spiked and cut',
    ],
    [
      'a spike the owner asked for in words they never wrote is refused',
      spikesProblem(
        { spikes: [spike('S1', { owner: 'load test the board' })] },
        { unknowns: 0, seams: [], ownerNotes: ['please spike the cache first'] },
      ),
      'not in the owner',
    ],
    [
      "a spike quoting the owner's note passes",
      spikesProblem(
        { spikes: [spike('S1', { owner: 'spike the cache first' })] },
        { unknowns: 0, seams: [], ownerNotes: ['Please spike the cache first.'] },
      ),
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
  ] as const)(
    'High: %s (bug: an R6 unknown or unproven seam with no spike; one approach accepted for hard-to-undo work; a plan with no measure of performance; a flagged plan left unanswered, or two plans superseded where the record holds one)',
    (_name, problem, expected) => {
      if (expected === null) expect(problem).toBeNull();
      else expect(problem).toContain(expected);
    },
  );
});

describe('what O1 flags and O2 lists', () => {
  test('High: similar open plans are flagged and unrelated ones are not (bug: a plan doing the same work not flagged, or an unrelated one flagged, so the leader confirms noise; a parked card for a file inside an area missed, or one for another area listed)', () => {
    const flags = similarPlans('Build the planning engine so agents plan their own work', [
      { id: 1, title: 'Planning engine', body: 'Agents plan their own work through the engine' },
      { id: 2, title: 'Dark mode', body: 'Swap the colours of the settings page' },
    ]);
    expect(flags.map((flag) => flag.id)).toEqual([1]);
  });

  test('parked cards naming an area are listed, others are not', () => {
    const cards = [
      { id: 7, title: 'Batch writes', notes: 'In server/modules/board/tasks.ts.', links: [] },
      { id: 8, title: 'Lighting', notes: 'The sun.', links: [] },
      { id: 9, title: 'Board UI', notes: 'The Task Board page.', links: [] },
      { id: 10, title: 'Retry', notes: '', links: ['server/modules/board/retry.ts:3-9'] },
    ];
    expect(
      parkedCardsFor(cards, [{ path: 'server/modules/board' }, { system: 'task board' }]).map(
        parkedLabel,
      ),
    ).toEqual(['#7 Batch writes', '#9 Board UI', '#10 Retry']);
  });
});

describe('the commit', () => {
  const FIRED = 'Batch card writes';
  // R6 with one unknown, O2 with one fired entry, O7 spiking the unknown, O9 with C1 waiting on the
  // spike and taking the entry and C2 depending on C1, O10 checking both and O12 listing both
  const MISSION = {
    who: 'a',
    what: 'b',
    why: 'c',
    endState: 'd',
    reading: 'I read this as one thing.',
    unsure: [],
    noParentReason: 'a one-off fix no strategic plan lists',
  };
  const standing = (changes: Record<string, unknown> = {}): Record<string, unknown> => ({
    O4: MISSION,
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
    O12: {
      verify: [
        { card: 'C1', lenses: ['security'] },
        { card: 'C2', lenses: [], noneBecause: 'nothing to review' },
      ],
    },
    O13: { owner: 1, docs: [{ path: 'docs/board.md', change: 'update', why: 'it names C1' }] },
    ...changes,
  });

  test.each([
    ['answers that agree commit', standing(), null],
    [
      'an O4 with no reading refuses at O4',
      standing({ O4: { who: 'a', what: 'b', why: 'c', endState: 'd' } }),
      ['O4', 'O4 has no answer that stands'],
    ],
    [
      'an O4 that says neither which strategic plan nor why none refuses at O4',
      standing({ O4: { ...MISSION, noParentReason: undefined } }),
      ['O4', 'Answer whether this plan belongs under a strategic plan'],
    ],
    [
      'an O4 naming a parent with no line refuses at O4',
      standing({ O4: { ...MISSION, noParentReason: undefined, parentPlanId: 40 } }),
      ['O4', 'parentPlanId goes with lineKey'],
    ],
    [
      'an O4 naming a line with no parent refuses at O4',
      standing({ O4: { ...MISSION, noParentReason: undefined, lineKey: 'L0' } }),
      ['O4', 'lineKey goes with parentPlanId'],
    ],
    [
      'an O4 naming a parent and a reason for none refuses at O4',
      standing({ O4: { ...MISSION, parentPlanId: 40, lineKey: 'L0' } }),
      ['O4', 'send one, not both'],
    ],
    [
      'an O4 naming a parent and its line commits',
      standing({
        O4: { ...MISSION, noParentReason: undefined, parentPlanId: 40, lineKey: 'L0' },
      }),
      null,
    ],
    [
      'a card O10 gives no criterion refuses at O10',
      standing({ O10: { checks: [{ card: 'C1', checks: ['a'] }] } }),
      ['O10', 'Card C2 has no done criterion'],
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
      'a card O12 does not list refuses at O12',
      standing({ O12: { verify: [{ card: 'C1', lenses: [], noneBecause: 'nothing to review' }] } }),
      ['O12', 'Card C2 is not listed'],
    ],
    [
      'an unknown with no spike refuses at O7',
      standing({ O7: { spikes: [] } }),
      ['O7', 'R6 unknown 1 has no spike'],
    ],
    [
      'a plan whose docs need no change commits',
      standing({ O13: { none: true, reason: 'x' } }),
      null,
    ],
    [
      'a plan in flight with no O13 answer refuses at O13',
      standing({ O13: undefined }),
      ['O13', 'O13 has no answer that stands'],
    ],
  ] as const)(
    "High: %s (bug: a plan committed from answers that no longer agree with each other (one checked against answers that changed after it): a card with no done criterion, a dependency on a card that is not there (dropped, so the card starts early), a spike nothing waits on, a fired parked entry nobody takes on, an unknown with no spike, a card O12 never gave lenses to (it would be filed with no verifier decision); an O4 answered before the planner's reading was asked, which would commit a plan with no reading; an O4 that names neither a strategic parent with its line nor a reason for none, which would commit an operational plan unplaced, as plan #41 was.)",
    (_name, answered, refused) => {
      const problem = commitProblem(answered);
      if (refused === null) expect(problem).toBeNull();
      else {
        expect(problem?.key).toBe(refused[0]);
        expect(problem?.why).toContain(refused[1]);
      }
    },
  );
});

describe('O13 documentation', () => {
  const DOC = { path: 'docs/board.md', change: 'update', why: 'it describes the commit' } as const;
  const refusal = (answer: unknown): string | null => {
    const shaped = v.safeParse(DocsAnswerSchema, answer);
    return shaped.success ? docsProblem(shaped.output) : shaped.issues[0].message;
  };

  test.each([
    ['docs with an owner pass', { owner: 3, docs: [DOC] }, null],
    [
      'six docs, the cap, pass',
      { owner: 3, docs: [1, 2, 3, 4, 5, 6].map((n) => ({ ...DOC, path: `docs/${n}.md` })) },
      null,
    ],
    [
      'seven docs are over the cap',
      { owner: 3, docs: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ ...DOC, path: `docs/${n}.md` })) },
      'Invalid length',
    ],
    [
      'none with a reason passes',
      { none: true, reason: 'a research plan: it changes no code' },
      null,
    ],
    ['none without a reason is refused', { none: true }, 'none needs reason'],
    ['none with a two-line reason is refused', { none: true, reason: 'one\ntwo' }, 'one line'],
    ['none with docs is refused', { none: true, reason: 'x', docs: [DOC] }, 'none goes alone'],
    ['neither docs nor none is refused', {}, 'Name the docs'],
    ['an empty docs list is refused', { owner: 3, docs: [] }, 'Name the docs'],
    ['docs with no owner are refused', { docs: [DOC] }, 'docs needs owner'],
    [
      'a code file is refused',
      { owner: 3, docs: [{ ...DOC, path: 'server/a.ts' }] },
      'is not a markdown doc',
    ],
    [
      'a doc with a line range is refused',
      { owner: 3, docs: [{ ...DOC, path: 'docs/board.md:3-9' }] },
      'is not a markdown doc',
    ],
    ['a doc named twice is refused', { owner: 3, docs: [DOC, DOC] }, 'named twice'],
    [
      'a change other than update or new is refused',
      { owner: 3, docs: [{ ...DOC, change: 'rewrite' }] },
      'Invalid',
    ],
  ] as const)(
    'High: %s (bug: a plan committing a docs card nobody owns, an empty or essay-sized docs list, a non-markdown file (code, or a citation with a line range) handed to the docs card, a doc named twice, or a "none" that leaves no reason for the plan to record.)',
    (_name, answer, refused) => {
      const why = refusal(answer);
      if (refused === null) expect(why).toBeNull();
      else expect(why).toContain(refused);
    },
  );

  test.each([
    [
      'a doc citing a touched file',
      'See `server/a.ts:12-30`.',
      ['server/a.ts:5-9'],
      ['server/a.ts'],
    ],
    [
      'a doc naming the folder of a touched file',
      'All of server/mod lives here.',
      ['server/mod/a.ts'],
      ['server/mod'],
    ],
    [
      'a doc naming a file inside a touched folder',
      'Read server/mod/b.ts first.',
      ['server/mod'],
      ['server/mod'],
    ],
    [
      'a longer name is not the touched file',
      'server/a.tsx and lib/server/a.ts',
      ['server/a.ts'],
      [],
    ],
    [
      'a path ending a sentence is a mention',
      'It is in server/a.ts.',
      ['server/a.ts'],
      ['server/a.ts'],
    ],
    ['a top-level folder alone is prose', 'The docs say so.', ['docs'], []],
    ['a top-level folder with a slash is a mention', 'Under docs/ only.', ['docs'], ['docs']],
    ['a top-level file has no folder needle', 'The server is fast.', ['server/a.ts'], []],
    ['a system with no path is not searched', 'The task board.', [], []],
  ] as const)(
    'High: candidates: %s (bug: a doc that cites a touched file left off the list, so its stale claim ships; a doc suggested for a longer name that merely starts with a touched path, a path inside another, a bare word in prose, or a code file that is not a doc, so the planner reads noise.)',
    (_name, text, touched, mentions) => {
      const { candidates } = docCandidates([{ path: 'docs/x.md', text }], touched);
      expect(candidates.flatMap((doc) => doc.mentions)).toEqual([...mentions]);
    },
  );

  test('candidates are docs only, the most mentions first', () => {
    const text = 'server/a.ts and server/b.ts';
    const { candidates, more } = docCandidates(
      [
        { path: 'server/a.ts', text },
        { path: 'docs/deep/one.md', text: 'server/a.ts' },
        { path: 'README.md', text },
        { path: 'client/README-dev.md', text: 'server/b.ts' },
        { path: '.claude/rules/x.md', text },
        { path: '.claude/rules/deep/y.md', text },
        { path: '.claude/plans/p.md', text },
        { path: 'notes.md', text },
      ],
      ['server/a.ts', 'server/b.ts'],
    );
    expect(candidates.map((doc) => doc.path)).toEqual([
      '.claude/rules/x.md',
      'README.md',
      'client/README-dev.md',
      'docs/deep/one.md',
    ]);
    expect(more).toBe(0);
  });

  test('High: the docs card criteria cover each doc, a new one, and nothing else (bug: a new doc\'s card with no criterion that the doc covers what it was added for, or a card missing the "nothing else changed" bound that keeps it from becoming an essay project)', () => {
    expect(
      docsCriteria([DOC, { path: 'docs/api.md', change: 'new', why: 'the plan_answer contract' }]),
    ).toEqual([
      "Every changed or added claim in docs/board.md cites the code it describes as path:start-end at the plan's final commit",
      'No sentence in docs/board.md describes behavior the code no longer has',
      'docs/api.md exists and describes the contract it was added for: the plan_answer contract',
      "Every changed or added claim in docs/api.md cites the code it describes as path:start-end at the plan's final commit",
      'No sentence in docs/api.md describes behavior the code no longer has',
      'No doc this plan did not need to change was changed',
    ]);
  });
});

describe('Medium: sentence-sized answer fields (bug: youCanNow or a seam name cut at the old 300 characters, the new 500 not enforced, or the 500 leaking to the title-sized fields that share SHORT_TEXT_MAX.)', () => {
  const objective = (youCanNow: string) => ({
    deliverables: [{ youCanNow, exitTest: { who: 'owner', does: 'opens the board page' } }],
  });
  const foundation = (seam: string) => ({ seams: [{ seam, unproven: true }], sharedState: 'none' });
  const spikeCovering = (seam: string) => ({
    spikes: [{ ...spike('S1', { seam }), covers: { seam } }],
    cut: [{ seam, why: 'cut' }],
  });
  const schemas = {
    youCanNow: [ObjectiveAnswerSchema, objective],
    'O6 seam': [FoundationAnswerSchema, foundation],
    'O7 seam': [SpikesAnswerSchema, spikeCovering],
  } as const;

  test.each(
    Object.entries(schemas).flatMap(([field, [schema, answerWith]]) => [
      [`${field} at 500`, schema, answerWith('x'.repeat(SENTENCE_TEXT_MAX)), true],
      [`${field} at 501`, schema, answerWith('x'.repeat(SENTENCE_TEXT_MAX + 1)), false],
    ]) as Array<[string, v.GenericSchema, unknown, boolean]>,
  )('%s', (_name, schema, answer, accepted) => {
    expect(v.safeParse(schema, answer).success).toBe(accepted);
  });

  test('a title stays at 300', () => {
    const titled = (title: string) => ({ spikes: [{ ...spike('S1', { unknown: 1 }), title }] });
    expect(v.safeParse(SpikesAnswerSchema, titled('x'.repeat(SHORT_TEXT_MAX))).success).toBe(true);
    expect(v.safeParse(SpikesAnswerSchema, titled('x'.repeat(SHORT_TEXT_MAX + 1))).success).toBe(
      false,
    );
  });
});
