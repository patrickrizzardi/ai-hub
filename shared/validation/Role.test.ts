import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { RoleInputSchema, roleNameKey } from './Role';

// High tier (data integrity). Bug caught: a role name that is stored with stray or doubled
// whitespace, or past varchar(255), or that differs from another only in case, which the
// (userId, lower(name)) unique index would then treat as two spellings of one role.
// null means rejected; a string is the name that gets stored.
const cases: Array<[name: string, input: string, expected: string | null]> = [
  ['plain', 'engineering', 'engineering'],
  ['surrounding whitespace is trimmed', '  qa \t', 'qa'],
  ['inner runs of whitespace collapse', 'front   end\tteam', 'front end team'],
  ['case is kept as typed', 'QA', 'QA'],
  ['empty', '', null],
  ['only whitespace', ' \t ', null],
  ['a newline', 'front\nend', null],
  ['max length', 'a'.repeat(120), 'a'.repeat(120)],
  ['one past max length', 'a'.repeat(121), null],
];

describe('RoleInputSchema name', () => {
  test.each(cases)('%s', (_name, input, expected) => {
    const result = v.safeParse(RoleInputSchema, { name: input });
    expect(result.success ? result.output.name : null).toBe(expected);
  });

  // Bug caught: two names differing only in case or spacing getting different keys, so the picker
  // offers "Create role" for a name that exists.
  test('names that differ in case or spacing share one key', () => {
    const key = (name: string): string => {
      const parsed = v.parse(RoleInputSchema, { name });
      return roleNameKey(parsed.name);
    };
    expect(key('Front  End')).toBe(key(' front end'));
  });
});
