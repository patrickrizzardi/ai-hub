import { expect, test } from 'bun:test';

import { MISMATCH, passwordProblems } from './passwordChange';

const SHORT = 'Password must be at least 8 characters.';

// Bug: a short new password or a mismatched confirmation sent to the hub (which would store a typo as the password), only one of two problems shown, or a valid pair refused at the 8-character edge or for spaces the owner typed. Tier: High (a validator).
test.each([
  ['a valid pair', 'staple horse', 'staple horse', {}],
  ['exactly 8 characters', '12345678', '12345678', {}],
  ['spaces count as characters', '        ', '        ', {}],
  ['7 characters', '1234567', '1234567', { newPassword: SHORT }],
  ['empty', '', '', { newPassword: SHORT }],
  ['a different confirmation', 'staple horse', 'staple hose', { confirm: MISMATCH }],
  ['a confirmation with a trailing space', 'staple horse', 'staple horse ', { confirm: MISMATCH }],
  ['short and different', 'hub2026', 'hub2027', { newPassword: SHORT, confirm: MISMATCH }],
  ['an empty confirmation', 'staple horse', '', { confirm: MISMATCH }],
] as const)('%s', (_case, newPassword, confirm, problems) => {
  expect(passwordProblems({ newPassword, confirm })).toEqual(problems);
});
