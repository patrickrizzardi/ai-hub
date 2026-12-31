import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { z } from 'zod';
import { hubTools } from '../../shared/validation/Claude';
import { CleanAnswersSchema, TroubledAnswersSchema } from '../../shared/validation/Aar';
import { HubSuggestionFileSchema } from '../../shared/validation/HubSuggestion';
import { LessonRecordSchema, LessonReviewSchema } from '../../shared/validation/Lesson';
import { hubToolsToMeasure } from '../modules/claude/tools';

const { tools } = hubToolsToMeasure([...hubTools], { toolTimeoutMs: 600_000, waitMs: 597_000 });

const toolSchema = (name: string): z.ZodObject => {
  const found = tools.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no hub tool ${name}`);
  return z.object(found.inputSchema as z.ZodRawShape);
};

const text = (length: number): string => 'x'.repeat(length);

type Case = { name: string; change: (valid: Record<string, unknown>) => Record<string, unknown> };

const withField = (field: string, value: unknown): Case['change'] => {
  return (valid) => ({ ...valid, [field]: value });
};

const lessonValid = {
  class: 'parallel agents with no shared schema diverge',
  cause: 'no contract in the plan',
  appliesWhen: 'plans with parallel workers',
  changeTargetKind: 'rule',
  changeTarget: 'planning rule: name the shared schema',
  endState: 'the rule names it',
  fromPlanId: 1,
};

const lessonCases: Array<Case> = [
  ...['class', 'cost'].flatMap((field) => [
    { name: `${field} empty`, change: withField(field, '') },
    { name: `${field} blank`, change: withField(field, '  \n ') },
    { name: `${field} at 4000`, change: withField(field, text(4000)) },
    { name: `${field} over 4000`, change: withField(field, text(4001)) },
    { name: `${field} at 4000 inside whitespace`, change: withField(field, ` ${text(4000)} `) },
  ]),
];

const reviewCases: Array<Case> = [
  { name: 'reason blank', change: withField('reason', '   ') },
  { name: 'reason at 2000', change: withField('reason', text(2000)) },
  { name: 'reason over 2000', change: withField('reason', text(2001)) },
  { name: 'reason at 2000 inside whitespace', change: withField('reason', ` ${text(2000)} `) },
];

const suggestionValid = { kind: 'fix', title: 'a bug', body: 'what is wrong' };

const suggestionCases: Array<Case> = [
  { name: 'title empty', change: withField('title', '') },
  { name: 'title blank', change: withField('title', '   ') },
  { name: 'title at 120', change: withField('title', text(120)) },
  { name: 'title over 120', change: withField('title', text(121)) },
  { name: 'title at 120 inside whitespace', change: withField('title', ` ${text(120)} `) },
  { name: 'body empty', change: withField('body', '') },
  { name: 'body blank', change: withField('body', '  ') },
  { name: 'body at 4000', change: withField('body', text(4000)) },
  { name: 'body over 4000', change: withField('body', text(4001)) },
  { name: 'body at 4000 inside whitespace', change: withField('body', ` ${text(4000)} `) },
];

const grounded = { quote: text(8), source: '[card #1 event 1]' };
const troubledValid = {
  supposed: 'the plan ran',
  happened: 'a block',
  causes: [{ cause: 'why', ...grounded }],
  sustain: [{ item: 'keep', ...grounded }],
  improve: ['fix'],
};
const cleanValid = { wentRight: [{ what: 'ran', why: 'clear', ...grounded }] };

const inCause = (change: Record<string, unknown>): Case['change'] => {
  return (valid) => ({ ...valid, causes: [{ cause: 'why', ...grounded, ...change }] });
};

const troubledCases: Array<Case> = [
  { name: 'supposed empty', change: withField('supposed', '') },
  { name: 'supposed over 4000', change: withField('supposed', text(4001)) },
  { name: 'happened blank', change: withField('happened', '  ') },
  { name: 'no causes', change: withField('causes', []) },
  {
    name: 'ten causes',
    change: withField(
      'causes',
      Array.from({ length: 10 }, () => ({ cause: 'why', ...grounded })),
    ),
  },
  {
    name: 'eleven causes',
    change: withField(
      'causes',
      Array.from({ length: 11 }, () => ({ cause: 'why', ...grounded })),
    ),
  },
  { name: 'no sustain', change: withField('sustain', []) },
  {
    name: 'eleven sustain items',
    change: withField(
      'sustain',
      Array.from({ length: 11 }, () => ({ item: 'keep', ...grounded })),
    ),
  },
  { name: 'no improve', change: withField('improve', []) },
  { name: 'eleven improve items', change: withField('improve', Array(11).fill('fix')) },
  { name: 'improve item empty', change: withField('improve', ['']) },
  { name: 'cause over 4000', change: inCause({ cause: text(4001) }) },
  { name: 'quote of 7', change: inCause({ quote: text(7) }) },
  { name: 'quote of 8', change: inCause({ quote: text(8) }) },
  { name: 'quote of 8 spaces is not trimmed', change: inCause({ quote: ' '.repeat(8) }) },
  { name: 'quote of 2000', change: inCause({ quote: text(2000) }) },
  { name: 'quote of 2001', change: inCause({ quote: text(2001) }) },
  { name: 'source of 2', change: inCause({ source: '[]' }) },
  { name: 'source of 2 inside whitespace', change: inCause({ source: ' ab ' }) },
  { name: 'source of 3', change: inCause({ source: '[a]' }) },
  { name: 'source of 200', change: inCause({ source: text(200) }) },
  { name: 'source of 201', change: inCause({ source: text(201) }) },
  { name: 'source of 200 inside whitespace', change: inCause({ source: ` ${text(200)} ` }) },
];

const cleanCases: Array<Case> = [
  { name: 'no entries', change: withField('wentRight', []) },
  {
    name: 'ten entries',
    change: withField(
      'wentRight',
      Array.from({ length: 10 }, () => ({ what: 'ran', why: 'clear', ...grounded })),
    ),
  },
  {
    name: 'eleven entries',
    change: withField(
      'wentRight',
      Array.from({ length: 11 }, () => ({ what: 'ran', why: 'clear', ...grounded })),
    ),
  },
  {
    name: 'why empty',
    change: withField('wentRight', [{ what: 'ran', why: '', ...grounded }]),
  },
  {
    name: 'what over 4000',
    change: withField('wentRight', [{ what: text(4001), why: 'clear', ...grounded }]),
  },
  {
    name: 'quote of 7',
    change: withField('wentRight', [{ what: 'ran', why: 'clear', ...grounded, quote: text(7) }]),
  },
  {
    name: 'source of 2',
    change: withField('wentRight', [{ what: 'ran', why: 'clear', ...grounded, source: 'ab' }]),
  },
];

// The tool schema is the first boundary an agent's input crosses (untrusted input); the server
// validator (shared/validation) stays the one source of truth these tests compare it with.
describe('High: the library tools accept exactly the input the server validator accepts', () => {
  const agree = (
    toolName: string,
    serverAccepts: (input: Record<string, unknown>) => boolean,
    valid: Record<string, unknown>,
    cases: Array<Case>,
  ): void => {
    test(`High: ${toolName} takes the valid input (bug: the tool's zod schema refusing or accepting a length, count or whitespace-padded value the hub's own validator decides the other way, so the agent is refused where the server would have stored the input, or the input reaches the server and fails there with a different message)`, () => {
      expect(toolSchema(toolName).safeParse(valid).success).toBe(true);
      expect(serverAccepts(valid)).toBe(true);
    });
    test.each(cases)(
      `High: ${toolName}: $name (bug: the tool's zod schema refusing or accepting a length, count or whitespace-padded value the hub's own validator decides the other way, so the agent is refused where the server would have stored the input, or the input reaches the server and fails there with a different message)`,
      ({ change }) => {
        const input = change(valid);
        expect(toolSchema(toolName).safeParse(input).success).toBe(serverAccepts(input));
      },
    );
  };

  const troubledAccepts = (input: Record<string, unknown>): boolean =>
    v.safeParse(TroubledAnswersSchema, input).success;
  const cleanAccepts = (input: Record<string, unknown>): boolean =>
    v.safeParse(CleanAnswersSchema, input).success;

  agree(
    'record_lesson',
    (input) => v.safeParse(LessonRecordSchema, input).success,
    lessonValid,
    lessonCases,
  );
  agree(
    'suggest_hub_change',
    (input) => v.safeParse(HubSuggestionFileSchema, input).success,
    suggestionValid,
    suggestionCases,
  );

  test.each(reviewCases)(
    "High: review_lesson: $name (bug: the tool's zod schema refusing or accepting a length, count or whitespace-padded value the hub's own validator decides the other way, so the agent is refused where the server would have stored the input, or the input reaches the server and fails there with a different message)",
    ({ change }) => {
      const input = change({ status: 'archived', reason: 'why' });
      expect(toolSchema('review_lesson').safeParse({ lessonId: 1, ...input }).success).toBe(
        v.safeParse(LessonReviewSchema, input).success,
      );
    },
  );

  test.each(troubledCases)(
    "High: submit_aar troubled answers: $name (bug: the tool's zod schema refusing or accepting a length, count or whitespace-padded value the hub's own validator decides the other way, so the agent is refused where the server would have stored the input, or the input reaches the server and fails there with a different message)",
    ({ change }) => {
      const answers = change(troubledValid);
      expect(toolSchema('submit_aar').safeParse({ planId: 1, answers }).success).toBe(
        troubledAccepts(answers),
      );
    },
  );

  test.each(cleanCases)(
    "High: submit_aar clean answers: $name (bug: the tool's zod schema refusing or accepting a length, count or whitespace-padded value the hub's own validator decides the other way, so the agent is refused where the server would have stored the input, or the input reaches the server and fails there with a different message)",
    ({ change }) => {
      const answers = change(cleanValid);
      expect(toolSchema('submit_aar').safeParse({ planId: 1, answers }).success).toBe(
        cleanAccepts(answers),
      );
    },
  );
});
