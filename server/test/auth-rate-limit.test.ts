import { afterAll, beforeAll, expect, test } from 'bun:test';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';

/*
 * The sign-up and sign-in limits (transport/http/auth.ts), on an app built with a limit of 3 a
 * minute so the test stays short; production's is ATTEMPTS_PER_MINUTE. Its own file because the
 * limit is set when the app is built, and auth.test.ts needs it out of the way. Run with the compose
 * stack up: see harness.ts.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ realAuth: true, authAttemptsPerMinute: 3 });
});

afterAll(async () => {
  await h.stop();
});

const post = async (path: string, body: unknown): Promise<{ status: number; json: unknown }> => {
  const response = await fetch(`${h.baseUrl}/api/v1/auth/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: TEST_ORIGIN },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() };
};

// High tier (authentication). Bug caught: password guessing left unthrottled (the hook not on the
// route, or failed attempts not counted), or the two routes sharing one budget, so a burst of
// failed sign-ins also locks sign-up out.
test('login and signup each have their own limit, and failed attempts count against it', async () => {
  const guess = { email: 'nobody@test.local', password: 'a wrong guess' };
  const logins = [];
  for (let attempt = 0; attempt < 4; attempt += 1) logins.push(await post('login', guess));
  expect(logins.map((answer) => answer.status)).toEqual([401, 401, 401, 429]);
  expect(logins[3]?.json).toEqual({ error: 'Too many attempts. Try again in a minute.' });

  const signups = [];
  for (let attempt = 0; attempt < 4; attempt += 1) signups.push(await post('signup', {}));
  expect(signups.map((answer) => answer.status)).toEqual([400, 400, 400, 429]);
});
