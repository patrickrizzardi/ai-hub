import { afterAll, beforeAll, expect, test } from 'bun:test';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';

/*
 * The sign-up, sign-in and password-change limits (transport/http/auth.ts), on an app built with a limit of 3 a
 * minute so the test stays short; production's is ATTEMPTS_PER_MINUTE. Its own file because the
 * limit is set when the app is built, and auth.test.ts needs it out of the way. The app trusts
 * `localhost` as its LAN proxy (transport/clientAddress.ts), so the test's own requests, from
 * 127.0.0.1, are the proxy's. Run with the compose stack up: see harness.ts.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    realAuth: true,
    authAttemptsPerMinute: 3,
    trustedProxyHost: 'localhost',
  });
});

afterAll(async () => {
  await h.stop();
});

const post = async (
  path: string,
  body: unknown,
  cookie?: string,
  forwardedFor?: string,
): Promise<{ status: number; json: unknown }> => {
  const response = await fetch(`${h.baseUrl}/api/v1/auth/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: TEST_ORIGIN,
      ...(cookie === undefined ? {} : { cookie }),
      ...(forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor }),
    },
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

// High tier (authentication). Bug caught: a stolen session left free to guess the current password
// (the hook not on the password route, or wrong guesses not counted), or requests with no session
// spending the budget (the limit's hook run before the sign-in hook), so anyone on the same address
// locks the owner out of changing their password. The user is made through the module, so the
// sign-up budget above is not spent.
test('password changes have their own limit, wrong current passwords count, and unsigned requests do not', async () => {
  const { signUp } = await import('../modules/auth/users');
  const { token } = await signUp(
    { name: 'Ann', email: `${crypto.randomUUID()}@test.local`, password: 'correct horse' },
    4,
  );
  const guess = { currentPassword: 'a wrong guess', newPassword: 'a new password' };
  const unsigned = [];
  for (let attempt = 0; attempt < 4; attempt += 1) unsigned.push(await post('password', guess));
  expect(unsigned.map((answer) => answer.status)).toEqual([401, 401, 401, 401]);
  const answers = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    answers.push(await post('password', guess, `hub_session=${token}`));
  }
  expect(answers.map((answer) => answer.status)).toEqual([400, 400, 400, 429]);
  expect(answers[3]?.json).toEqual({ error: 'Too many attempts. Try again in a minute.' });
});

// High tier (authentication). Bug caught: behind the LAN proxy every client counted as the proxy,
// so one person's wrong passwords lock everyone out of signing in, or the routes' limiter not
// given the app's key.
test('behind the proxy each client has its own sign-in budget', async () => {
  const guess = { email: 'nobody@test.local', password: 'a wrong guess' };
  const first = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    first.push((await post('login', guess, undefined, '198.51.100.7')).status);
  }
  expect(first).toEqual([401, 401, 401, 429]);
  expect((await post('login', guess, undefined, '198.51.100.8')).status).toBe(401);
});
