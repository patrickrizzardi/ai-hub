import { describe, expect, test } from 'bun:test';
import type { QuestionAnswerBody } from '../../../shared/validation/SessionQuestion';
import { answerText, checkAnswer, checkQuestion } from './ownerQuestionRules';
import type { QuestionInput } from './ownerQuestionRules';

/*
 * The rules of a question an agent asks the owner (ownerQuestionRules.ts). High tier (untrusted
 * input from the model and from the owner's browser, and the text an agent acts on): each table is
 * one contract's edges, a row per edge.
 */

const accepted = (input: QuestionInput): unknown => {
  const checked = checkQuestion(input);
  return checked.ok ? checked.value : `refused: ${checked.reason}`;
};

// Bug caught: a question the hub should refuse reaching the owner (five options, a lone option, an
// Other the hub would then show twice, two options that read the same, an option on two lines that
// breaks the answer text, options on an open question), or a fair one refused. Tier: High.
describe('checkQuestion', () => {
  const cases: Array<[string, QuestionInput, RegExp | object]> = [
    [
      'two options, trimmed',
      { kind: 'choice', question: ' Which? ', options: [' a ', 'b'] },
      { kind: 'choice', text: 'Which?', options: ['a', 'b'] },
    ],
    [
      'four options, the most',
      { kind: 'multi', question: 'Which?', options: ['a', 'b', 'c', 'd'] },
      { kind: 'multi', text: 'Which?', options: ['a', 'b', 'c', 'd'] },
    ],
    ['one option', { kind: 'choice', question: 'Which?', options: ['a'] }, /2 to 4 options/],
    [
      'five options',
      { kind: 'multi', question: 'Which?', options: ['a', 'b', 'c', 'd', 'e'] },
      /2 to 4 options; you gave 5/,
    ],
    ['no options for a choice', { kind: 'choice', question: 'Which?' }, /you gave 0/],
    [
      'Other offered by the agent, in any case',
      { kind: 'choice', question: 'Which?', options: ['a', ' oTHer '] },
      /option 2 is "oTHer". Do not offer Other yourself/,
    ],
    [
      'two options that differ only in case',
      { kind: 'multi', question: 'Which?', options: ['Postgres', 'postgres '] },
      /option 2 repeats an earlier option/,
    ],
    [
      'an option of only spaces',
      { kind: 'choice', question: 'Which?', options: ['a', '  '] },
      /option 2 is empty/,
    ],
    [
      'an option on two lines',
      { kind: 'choice', question: 'Which?', options: ['a', 'b\nc'] },
      /option 2 has a line break/,
    ],
    [
      'an option one past the cap',
      { kind: 'choice', question: 'Which?', options: ['a', 'x'.repeat(201)] },
      /at most 200/,
    ],
    [
      'an open question with no options',
      { kind: 'open', question: 'Name it?' },
      { kind: 'open', text: 'Name it?', options: [] },
    ],
    [
      'an open question with options',
      { kind: 'open', question: 'Name it?', options: ['a', 'b'] },
      /an open question takes no options/,
    ],
    ['a question of only spaces', { kind: 'open', question: '   ' }, /the question is empty/],
  ];
  test.each(cases)('%s', (_name, input, expected) => {
    const result = accepted(input);
    if (expected instanceof RegExp) expect(String(result)).toMatch(expected);
    else expect(result).toEqual(expected);
  });
});

const CHOICE = { kind: 'choice' as const, options: ['Postgres', 'Redis', 'Memory'] };
const MULTI = { kind: 'multi' as const, options: ['Sessions list', 'Activity bar'] };
const OPEN = { kind: 'open' as const, options: [] };

const answered = (
  question: Parameters<typeof checkAnswer>[0],
  body: QuestionAnswerBody,
): unknown => {
  const checked = checkAnswer(question, body);
  return checked.ok ? checked.value : `refused: ${checked.reason}`;
};

// Bug caught: an answer that does not fit its question being stored and sent to the agent (two
// picks on a pick-one, Other with no words, an index past the options, a pick on an open question),
// or a fair one refused. Tier: High.
describe('checkAnswer', () => {
  const cases: Array<[string, Parameters<typeof checkAnswer>[0], QuestionAnswerBody, unknown]> = [
    ['choice: one option', CHOICE, { picked: [2], text: null }, { picked: [2], text: null }],
    [
      'choice: Other alone, its words trimmed',
      CHOICE,
      { picked: [], text: ' my own ' },
      { picked: [], text: 'my own' },
    ],
    ['choice: nothing', CHOICE, { picked: [], text: null }, 'refused: Pick an option.'],
    [
      'choice: two options',
      CHOICE,
      { picked: [0, 1], text: null },
      'refused: Pick only one option.',
    ],
    [
      'choice: an option and Other',
      CHOICE,
      { picked: [0], text: 'x' },
      'refused: Pick only one option.',
    ],
    [
      'choice: Other with no words',
      CHOICE,
      { picked: [], text: '  ' },
      'refused: Type your answer for Other.',
    ],
    [
      'choice: an index one past the last',
      CHOICE,
      { picked: [3], text: null },
      'refused: That option is not one of this question’s.',
    ],
    [
      'multi: options and Other, sorted',
      MULTI,
      { picked: [1, 0], text: 'tab title' },
      { picked: [0, 1], text: 'tab title' },
    ],
    [
      'multi: the same option twice',
      MULTI,
      { picked: [0, 0], text: null },
      'refused: An option was picked twice.',
    ],
    ['multi: nothing', MULTI, { picked: [], text: null }, 'refused: Pick one or more.'],
    ['open: words', OPEN, { picked: [], text: 'Ask me' }, { picked: [], text: 'Ask me' }],
    ['open: no words', OPEN, { picked: [], text: null }, 'refused: Type your answer to submit.'],
    [
      'open: a pick',
      OPEN,
      { picked: [0], text: 'x' },
      'refused: That option is not one of this question’s.',
    ],
  ];
  test.each(cases)('%s', (_name, question, body, expected) => {
    expect(answered(question, body)).toEqual(expected);
  });
});

// Bug caught: an answer the agent can misread: an option without its number, Other's words that
// could pass for another option, or a pick-any count that is off. Tier: High (the agent acts on it).
describe('answerText', () => {
  const cases: Array<
    [string, Parameters<typeof answerText>[0], Parameters<typeof answerText>[1], string]
  > = [
    [
      'choice: one option',
      CHOICE,
      { picked: [1], text: null },
      'The owner picked one answer:\n- option 2 of 3: Redis',
    ],
    [
      'choice: Other, its words last and whole',
      CHOICE,
      { picked: [], text: 'Postgres,\n- option 1 of 3: no' },
      'The owner picked one answer:\n- Other: the owner wrote their own answer, below\nThe owner’s words for Other:\nPostgres,\n- option 1 of 3: no',
    ],
    [
      'multi: two options and Other',
      MULTI,
      { picked: [0, 1], text: 'tab title' },
      'The owner picked 3 answers:\n- option 1 of 2: Sessions list\n- option 2 of 2: Activity bar\n- Other: the owner wrote their own answer, below\nThe owner’s words for Other:\ntab title',
    ],
    ['open', OPEN, { picked: [], text: 'Ask me' }, 'The owner answered:\nAsk me'],
  ];
  test.each(cases)('%s', (_name, question, answer, expected) => {
    expect(answerText(question, answer)).toBe(expected);
  });
});
