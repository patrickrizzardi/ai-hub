import { afterAll, beforeAll, expect, test } from 'bun:test';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';

/*
 * The sign-in limit behind the Cloudflare tunnel (transport/clientAddress.ts). The app trusts
 * `localhost` as both its LAN proxy and its tunnel connector, so the test's own requests, from
 * 127.0.0.1, are Caddy's, and a request whose last X-Forwarded-For is 127.0.0.1 is the connector's,
 * as Caddy writes it. Run with the compose stack up: see harness.ts.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    realAuth: true,
    authAttemptsPerMinute: 3,
    trustedProxyHost: 'localhost',
    trustedConnectorHost: 'localhost',
  });
});

afterAll(async () => {
  await h.stop();
});

const failedLogin = async (headers: Record<string, string>): Promise<number> => {
  const response = await fetch(`${h.baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: TEST_ORIGIN, ...headers },
    body: JSON.stringify({ email: 'nobody@test.local', password: 'a wrong guess' }),
  });
  return response.status;
};

// High tier (authentication). Bug caught: behind the tunnel every visitor counted as the connector,
// so one visitor's wrong passwords lock the owner out of signing in; or a visitor choosing their
// budget with a forged X-Forwarded-For entry before the one Caddy wrote.
test('through the tunnel each visitor has their own budget, by CF-Connecting-IP', async () => {
  const first = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    first.push(
      await failedLogin({
        'cf-connecting-ip': '203.0.113.7',
        'x-forwarded-for': `6.6.6.${attempt}, 127.0.0.1`,
      }),
    );
  }
  expect(first).toEqual([401, 401, 401, 429]);
  expect(
    await failedLogin({ 'cf-connecting-ip': '203.0.113.8', 'x-forwarded-for': '127.0.0.1' }),
  ).toBe(401);
});

// High tier (authentication). Bug caught: a LAN client, whose own address Caddy writes last,
// choosing a fresh budget on every guess by forging CF-Connecting-IP.
test('a LAN client forging CF-Connecting-IP counts under its own address', async () => {
  const answers = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    answers.push(
      await failedLogin({
        'cf-connecting-ip': `203.0.113.${attempt}`,
        'x-forwarded-for': '198.51.100.20',
      }),
    );
  }
  expect(answers).toEqual([401, 401, 401, 429]);
});
