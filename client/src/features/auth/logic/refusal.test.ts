import { expect, test } from 'bun:test';

import { ApiError } from '../../library/api/http';
import { refusalOf, UNREACHABLE } from './refusal';

const fields = ['name', 'email', 'password'] as const;

// Bug: a refusal that names no field (no answer at all, or an answer with no issues, such as a 429) is swallowed, so the form re-enables with nothing said. Tier: Medium (the sign-in and create-account error states; the fake hub sends no 429).
test.each([
  [
    'a network failure says the hub could not be reached',
    new TypeError('Failed to fetch'),
    UNREACHABLE,
  ],
  [
    "a refusal with no issues shows the hub's own message",
    new ApiError(429, 'Too many attempts. Try again in a minute.'),
    'Too many attempts. Try again in a minute.',
  ],
] as const)('%s, in the banner', (_case, error, message) => {
  expect(refusalOf(error, fields)).toEqual({ fields: {}, banner: [message] });
});
