import { describe, expect, test } from 'bun:test';
import { threeWay } from './threeWay';
import type { Outcome, PathTexts } from './threeWay';

/*
 * A state machine that decides what is written to a repository and what is deleted from the hub;
 * each row is one cell of the table.
 */

const A = 'a';
const B = 'b';
const C = 'c';

const cases: Array<[string, PathTexts, Outcome]> = [
  ['nothing anywhere', { hub: null, file: null, last: null }, 'drop'],
  ['agreed', { hub: A, file: A, last: A }, 'idle'],
  ['new hub rule', { hub: A, file: null, last: null }, 'export'],
  ['hub edited', { hub: B, file: A, last: A }, 'export'],
  ['hub deleted', { hub: null, file: A, last: A }, 'export'],
  ['new repo file', { hub: null, file: A, last: null }, 'import'],
  ['repo edited', { hub: A, file: B, last: A }, 'import'],
  ['repo deleted', { hub: A, file: null, last: A }, 'import'],
  ['same edit on both sides', { hub: B, file: B, last: A }, 'adopt'],
  ['first export merged', { hub: A, file: A, last: null }, 'adopt'],
  ['both deleted', { hub: null, file: null, last: A }, 'adopt'],
  ['both edited differently', { hub: B, file: C, last: A }, 'conflict'],
  ['hub edited, repo deleted', { hub: B, file: null, last: A }, 'conflict'],
  ['hub deleted, repo edited', { hub: null, file: B, last: A }, 'conflict'],
  ['new rule and new file at one path, different', { hub: A, file: B, last: null }, 'conflict'],
];

describe('threeWay', () => {
  test.each(cases)(
    "High: %s (bug: a case that sends the hub's text over a repository change, or imports over a hub change, or drops a path that still has a side)",
    (_name, texts, outcome) => {
      expect(threeWay(texts)).toBe(outcome);
    },
  );
});
