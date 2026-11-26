import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { issuesText } from './issueText';

const Schema = v.strictObject({
  name: v.pipe(v.string(), v.minLength(1, 'Required')),
  limit: v.number(),
  tags: v.array(v.string()),
  level: v.picklist(['low', 'high']),
  note: v.string('Say it in words'),
  size: v.pipe(v.string(), v.minLength(3)),
});

const valid = { name: 'a', limit: 1, tags: [], level: 'low', note: 'n', size: 'abc' };

// High tier (untrusted input). Bug caught: a refusal that says `Expected "traps" but received
// undefined` for a key that was simply not sent, hiding which side was wrong.
describe('issuesText', () => {
  test.each([
    ['a missing key', { ...valid, name: undefined }, 'name: missing (required)'],
    ['an absent key', { limit: 1 }, 'name: missing (required)'],
    ['a wrong type', { ...valid, limit: 'ten' }, 'limit: expected a number, got a string'],
    ['an array for a string', { ...valid, size: ['x'] }, 'size: expected a string, got an array'],
    ['a nested wrong type', { ...valid, tags: [1] }, 'tags.0: expected a string, got a number'],
    ['an unknown key', { ...valid, extra: 1 }, 'extra: not accepted (unknown key)'],
    ['a wrong literal', { ...valid, level: 'mid' }, 'level: expected "low" or "high", got "mid"'],
    ['a message the schema set', { ...valid, name: '' }, 'name: Required'],
    ['a custom type message', { ...valid, note: 5 }, 'note: Say it in words'],
    [
      'a pipe default',
      { ...valid, size: 'ab' },
      'size: Invalid length: Expected >=3 but received 2',
    ],
    ['no object at all', 'text', 'input: expected an object, got a string'],
  ])('words %s', (_name, input, expected) => {
    const result = v.safeParse(Schema, input);
    expect(result.success).toBe(false);
    const text = issuesText(result.issues ?? []);
    expect(text).toContain(expected);
    expect(text).not.toContain('received undefined');
  });
});
