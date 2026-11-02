import { expect, test } from 'bun:test';

import { makeTask } from '../features/board/fixtures';
import { ApiError } from '../features/library/api/http';
import type { FailureKind } from './failure';
import { conflictCard, conflictOf, describeFailure } from './failure';

const body409 = {
  error: 'This card changed since you loaded it',
  current: makeTask(3, { version: 4 }),
};

// Bug: a refused write's fresh card is not swapped into the cache (the card keeps showing the stale
// row), or a malformed or non-409 body is read as one and puts a bogus row in. Tier: High (decides
// whether a row enters the shared cache).
test.each([
  ['a 409 with the board’s body', new ApiError(409, body409.error, [], body409), true],
  ['a 409 whose body has no current row', new ApiError(409, 'x', [], { error: 'x' }), false],
  ['a 409 whose body is not an object', new ApiError(409, 'x', [], 'nope'), false],
  ['a 409 with no body at all', new ApiError(409, 'x'), false],
  ['a 400 carrying the same body', new ApiError(400, body409.error, [], body409), false],
  ['a plain Error', new Error('x'), false],
  ['a thrown string', 'x', false],
] as Array<[string, unknown, boolean]>)('conflictOf: %s', (_name, error, found) => {
  expect(conflictOf(error) !== null).toBe(found);
  expect(conflictCard(error)?.id ?? null).toBe(found ? 3 : null);
});

test('conflictOf gives the message and the hub’s current row', () => {
  const conflict = conflictOf(new ApiError(409, body409.error, [], body409));
  expect(conflict?.error).toBe('This card changed since you loaded it');
  expect(conflict?.current).toMatchObject({ id: 3, version: 4 });
});

// Bug: the browser's own wording ("Failed to fetch") or a bare status reaches the screen, or a
// dropped connection is worded "nothing was sent" when the hub may have committed the write, which
// invites a blind retry that duplicates a create. Tier: Medium (the failure copy the board, its
// composer and the Inbox's approvals share).
test.each([
  ['a dropped connection', new TypeError('Failed to fetch'), 'unreachable', /not confirmed/],
  [
    'an unreadable answer',
    new SyntaxError('Unexpected token < in JSON'),
    'unknown',
    /not confirmed/,
  ],
  ['a hub error', new ApiError(503, 'The server answered 503'), 'server', /not confirmed/],
  [
    'a refusal with a message',
    new ApiError(400, 'A rejection needs a note'),
    'refused',
    /^A rejection needs a note$/,
  ],
] as Array<[string, unknown, FailureKind, RegExp]>)(
  'describeFailure: %s',
  (_name, error, kind, words) => {
    const failure = describeFailure(error);
    expect(failure.kind).toBe(kind);
    expect(failure.unconfirmed).toBe(kind !== 'refused');
    expect(failure.message).not.toMatch(/nothing was sent/i);
    expect(failure.message).toMatch(words);
    expect(failure.message).not.toMatch(/Failed to fetch|Unexpected token|answered 503/);
  },
);
