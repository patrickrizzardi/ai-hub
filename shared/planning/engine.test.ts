import { describe, expect, test } from 'bun:test';
import {
  answerable,
  currentQuestion,
  deferrable,
  isFinished,
  openQuestions,
  reopenedBy,
  reopenedByAnswer,
} from './engine';
import type { AnswerStates } from './engine';

/*
 * The guided session's state machine (High tier: a state machine whose wrong answer lets a plan
 * commit with a needed question open, or asks questions out of order). Table-driven over the
 * routing sequence, whose R7 is the one branch: asked only when the route is not built.
 */

const KIND = { kind: 'build' };
const ONE = {
  deliverables: [{ youCanNow: 'x', exitTest: { who: 'the owner', does: 'opens the page' } }],
};
const QUOTE = { quote: 'ship the board today', messageId: 1 };
const SMALL = { areas: [{ system: 'board' }], agents: 1 };
const LARGE = { areas: [{ system: 'a' }], agents: 9 };
const NONE = { none: true };
const DATA = { items: [{ what: 'drops a column', kind: 'data' }] };

const answered = (answer: unknown): AnswerStates[string] => ({ status: 'answered', answer });
const deferred = { status: 'deferred', answer: null } as const;

// R1 to R6 answered; `size` and `hard` pick the route.
const routed = (size: unknown, hard: unknown, extra: AnswerStates = {}): AnswerStates => ({
  R1: answered(KIND),
  R2: answered(ONE),
  R3: answered(QUOTE),
  R4: answered(size),
  R5: answered(hard),
  R6: answered(NONE),
  ...extra,
});

describe('which question is current, and when routing may finish', () => {
  // Bug caught: questions asked out of order; a deferred question asked again before the rest; a
  // reopened earlier question not asked first; the route choice asked for a built route, or not
  // asked for an unbuilt one; routing finishing with a question deferred.
  test.each([
    ['nothing answered asks R1', {}, 'R1', false],
    ['R1 and R2 answered asks R3', { R1: answered(KIND), R2: answered(ONE) }, 'R3', false],
    [
      'a deferred R3 is skipped for R4',
      { R1: answered(KIND), R2: answered(ONE), R3: deferred },
      'R4',
      false,
    ],
    ['all answered, a card route, nothing current and finished', routed(SMALL, NONE), null, true],
    [
      'R6 deferred: nothing current, and not finished',
      { ...routed(SMALL, NONE), R6: deferred },
      null,
      false,
    ],
    ['large and hard to undo asks the route choice', routed(LARGE, DATA), 'R7', false],
    [
      'the route choice answered finishes',
      routed(LARGE, DATA, { R7: answered({ proceed: 'rapid' }) }),
      null,
      true,
    ],
    [
      'a reopened R2 is current before a later open question',
      { R1: answered(KIND), R2: { status: 'reopened', answer: ONE }, R3: deferred },
      'R2',
      false,
    ],
  ] as const)('%s', (_name, states, current, finished) => {
    expect(currentQuestion('routing', states)?.key ?? null).toBe(current);
    expect(isFinished('routing', states)).toBe(finished);
  });
});

describe('what each move may do', () => {
  const midway: AnswerStates = { R1: answered(KIND), R2: deferred, R3: answered(QUOTE) };

  // Bug caught: an answer saved to a question not yet reached, or over one that stands; a deferred
  // question that can never be answered; a defer of anything but the current question.
  test.each([
    ['answer the current question', answerable('routing', midway, 'R4'), 'R4'],
    ['answer a deferred question by its key', answerable('routing', midway, 'R2'), 'R2'],
    ['answer a question not reached yet', answerable('routing', midway, 'R5'), 'not asked yet'],
    ['answer a question that stands', answerable('routing', midway, 'R1'), 'plan_revisit'],
    ['answer a key that does not exist', answerable('routing', midway, 'R99'), 'no question'],
    [
      'answer a question of another sequence',
      answerable('rapid', midway, 'R4'),
      'routing questions',
    ],
    ['defer the current question', deferrable('routing', midway, 'R4'), 'R4'],
    [
      'defer a question that is not current',
      deferrable('routing', midway, 'R1'),
      'Only the current',
    ],
  ] as const)('%s', (_name, result, expected) => {
    if ('refused' in result) expect(result.refused).toContain(expected);
    else expect(result.key).toBe(expected);
  });

  // Bug caught: a revisit leaving an answer built on the revisited one standing (R7 on R4), or
  // reopening answers not built on it; a revisit of a question never answered.
  test.each([
    ['revisiting R4 reopens the route choice built on it', 'R4', ['R4', 'R7']],
    ['revisiting R3 reopens only R3', 'R3', ['R3']],
    ['revisiting R7 reopens only R7', 'R7', ['R7']],
  ] as const)('%s', (_name, key, reopened) => {
    const states = routed(LARGE, DATA, { R7: answered({ proceed: 'rapid' }) });
    expect(reopenedBy('routing', states, key)).toEqual([...reopened]);
  });

  test('a revisit of a question with no answer is refused, and a reopened one is open', () => {
    const result = reopenedBy('routing', { R1: answered(KIND) }, 'R2');
    expect('refused' in result ? result.refused : result).toContain('nothing to revisit');
    const reopened: AnswerStates = {
      ...routed(SMALL, NONE),
      R4: { status: 'reopened', answer: SMALL },
    };
    expect(openQuestions('routing', reopened).map(({ key }) => key)).toEqual(['R4']);
    expect(isFinished('routing', reopened)).toBe(false);
  });
});

describe('the rapid operational sequence', () => {
  const UNKNOWN = {
    items: [{ question: 'Does it scale?', searched: [{ where: 'code', what: 'x' }] }],
  };
  const SEAMS = (unproven: boolean) => ({
    seams: [unproven ? { seam: 'schema', unproven: true } : { seam: 'schema', proven: 'a test' }],
    sharedState: 'none',
  });
  // routing settled for rapid, and O1 to O6 answered with `foundation`
  const toO6 = (
    unknowns: unknown,
    foundation: unknown,
    extra: AnswerStates = {},
  ): AnswerStates => ({
    ...routed({ areas: [{ system: 'a' }, { system: 'b' }], agents: 1 }, NONE),
    R6: answered(unknowns),
    O1: answered({ calls: [] }),
    O2: answered({ marks: [] }),
    O3: answered({}),
    O4: answered({}),
    O5: answered({}),
    O6: answered(foundation),
    ...extra,
  });

  // Bug caught: spikes skipped, so the owner never sees the unknowns and spikes check (with nothing
  // unknown they may still add one); the plan committing with a needed question deferred, without
  // the docs question, or before the owner's review of the whole draft.
  test.each([
    ['no unknown and every seam proven still asks O7', toO6(NONE, SEAMS(false)), 'O7', false],
    ['an R6 unknown asks O7', toO6(UNKNOWN, SEAMS(false)), 'O7', false],
    ['an unproven seam asks O7', toO6(NONE, SEAMS(true)), 'O7', false],
    [
      'everything answered but a deferred O5: nothing current, and no commit',
      toO6(NONE, SEAMS(false), {
        O5: deferred,
        O7: answered({}),
        O8: answered({}),
        O9: answered({}),
        O10: answered({}),
        O11: answered({}),
        O12: answered({}),
        O13: answered({}),
        O14: answered({}),
      }),
      null,
      false,
    ],
    // a session that answered O12 before O13 existed asks it next instead of committing without it
    [
      'O12 answered and O13 not asks O13, and does not commit',
      toO6(NONE, SEAMS(false), {
        O7: answered({}),
        O8: answered({}),
        O9: answered({}),
        O10: answered({}),
        O11: answered({}),
        O12: answered({}),
      }),
      'O13',
      false,
    ],
    [
      "everything answered through O13 asks O14, the owner's review, and does not commit",
      toO6(NONE, SEAMS(false), {
        O7: answered({}),
        O8: answered({}),
        O9: answered({}),
        O10: answered({}),
        O11: answered({}),
        O12: answered({}),
        O13: answered({}),
      }),
      'O14',
      false,
    ],
    [
      'everything answered through O14 commits',
      toO6(NONE, SEAMS(false), {
        O7: answered({}),
        O8: answered({}),
        O9: answered({}),
        O10: answered({}),
        O11: answered({}),
        O12: answered({}),
        O13: answered({}),
        O14: answered({}),
      }),
      null,
      true,
    ],
  ] as const)('%s', (_name, states, current, finished) => {
    expect(currentQuestion('rapid', states)?.key ?? null).toBe(current);
    expect(isFinished('rapid', states)).toBe(finished);
  });

  // Bug caught: a question asked, or answerable by key, while a question it is built on is deferred,
  // so O10's checks are written against cards O9 has not settled, or O9's against spikes O7 has not
  // (a skipped O7 waits on the O6 that decides whether it is asked); an answer to a deferred
  // question that leaves standing what an older session answered on top of it.
  test.each([
    [
      'a deferred O9 skips O10, built on it, for O11',
      toO6(NONE, SEAMS(false), { O7: answered({}), O8: answered({}), O9: deferred }),
      'O11',
      'O10',
      'built on O9',
    ],
    [
      'a deferred O6 holds back O7, built on it, and O9, built on O7',
      toO6(NONE, SEAMS(false), { O6: deferred, O8: answered({}) }),
      'O11',
      'O9',
      'built on O7',
    ],
    [
      'a deferred O7 holds O9 back, and O9 is not answerable by key',
      toO6(UNKNOWN, SEAMS(false), { O7: deferred, O8: answered({}) }),
      'O11',
      'O9',
      'built on O7',
    ],
  ] as const)('%s', (_name, states, current, blocked, why) => {
    expect(currentQuestion('rapid', states)?.key ?? null).toBe(current);
    const refused = answerable('rapid', states, blocked);
    expect('refused' in refused ? refused.refused : refused.key).toContain(why);
  });

  test('answering a deferred O7 by key reopens the O9 and O10 an older session answered on it', () => {
    const states = toO6(UNKNOWN, SEAMS(false), {
      O7: deferred,
      O8: answered({}),
      O9: answered({}),
      O10: answered({}),
    });
    expect(reopenedByAnswer('rapid', states, 'O7')).toEqual(['O9', 'O10']);
    expect(reopenedByAnswer('rapid', states, 'O8')).toEqual([]);
  });

  // Bug caught: a revisit that stops at an answer already reopened, leaving the answers built on
  // that one standing (O6, then O7 reopened, then O9 answered by key after a defer, and O10 on O9).
  test('revisiting O6 reopens what stands on it through an already reopened O7', () => {
    const states = toO6(UNKNOWN, SEAMS(true), {
      O7: { status: 'reopened', answer: {} },
      O9: answered({}),
      O10: answered({}),
    });
    expect(reopenedBy('rapid', states, 'O6')).toEqual(['O6', 'O9', 'O10']);
  });
});

describe('the brainstorm', () => {
  const probes = (count: number): AnswerStates =>
    Object.fromEntries(
      ['B1', 'B2', 'B3', 'B4', 'B5', 'B6'].slice(0, count).map((key) => [key, answered({})]),
    );

  // High tier (the engine's state machine). Bug caught: the probes asked out of order or the
  // brainstorm finishing with one unanswered, so the session routes before the owner answered all
  // six; a bank question made current or needed to finish, so the optional bank blocks routing; a
  // bank question refused once the session moved on, or skipped and revisited like a probe.
  test.each([
    ['nothing answered asks B1', currentQuestion('brainstorm', {})?.key ?? null, 'B1'],
    ['five probes answered asks B6', currentQuestion('brainstorm', probes(5))?.key ?? null, 'B6'],
    ['five probes answered does not finish', isFinished('brainstorm', probes(5)), false],
    ['six probes and no bank question finish', isFinished('brainstorm', probes(6)), true],
    [
      'a bank question is answerable on the rapid questions',
      ((result) => ('refused' in result ? result.refused : result.key))(
        answerable('rapid', {}, 'QI1'),
      ),
      'QI1',
    ],
    [
      'a bank question answered once can be answered again',
      ((result) => ('refused' in result ? result.refused : result.key))(
        answerable('brainstorm', { QD2: answered({}) }, 'QD2'),
      ),
      'QD2',
    ],
    [
      'a bank question cannot be deferred',
      ((result) => ('refused' in result ? result.refused : result.key))(
        deferrable('brainstorm', {}, 'QI1'),
      ),
      'is optional and never needed',
    ],
    [
      'a bank question cannot be revisited',
      ((result) => (Array.isArray(result) ? result.join() : result.refused))(
        reopenedBy('brainstorm', { QI1: answered({}) }, 'QI1'),
      ),
      'answer it again with plan_answer',
    ],
  ] as const)('%s', (_name, got, expected) => {
    if (typeof got === 'string') expect(got).toContain(String(expected));
    else expect(got).toBe(expected === true);
  });
});
