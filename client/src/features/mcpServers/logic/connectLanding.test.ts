import { expect, test } from 'bun:test';

import { landingWords, readLanding } from './connectLanding';

test("High: the callback’s query is read, and anything else is ignored (bug: a made-up query (a bad code, a text id) is trusted as the hub's answer)", () => {
  expect(readLanding(new URLSearchParams('oauth=connected&server=7'))).toEqual({
    ok: true,
    serverId: 7,
    reason: null,
  });
  expect(readLanding(new URLSearchParams('oauth=failed&reason=state_invalid'))).toEqual({
    ok: false,
    serverId: null,
    reason: 'state_invalid',
  });
  expect(readLanding(new URLSearchParams('oauth=failed&reason=made_up&server=abc'))).toEqual({
    ok: false,
    serverId: null,
    reason: null,
  });
  expect(readLanding(new URLSearchParams('oauth=maybe'))).toBeNull();
  expect(readLanding(new URLSearchParams(''))).toBeNull();
});

test('a failure says what the hub says of its reason', () => {
  expect(landingWords({ ok: false, serverId: null, reason: 'provider_denied' })).toContain(
    'refused or cancelled',
  );
  expect(landingWords({ ok: false, serverId: null, reason: null })).toBe('The sign-in failed.');
});
