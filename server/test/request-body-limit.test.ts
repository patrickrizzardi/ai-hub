import { afterAll, beforeAll, expect, test } from 'bun:test';
import { MAX_REQUEST_BODY_BYTES } from '../transport/app';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';

/*
 * The request body limit (transport/app.ts MAX_REQUEST_BODY_BYTES), through the unauthenticated
 * sign-in route. Run with the compose stack up: see harness.ts.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ realAuth: true });
});

afterAll(async () => {
  await h.stop();
});

const signInWithPasswordOf = async (
  passwordBytes: number,
): Promise<{ status: number; json: unknown }> => {
  const response = await fetch(`${h.baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: TEST_ORIGIN },
    body: JSON.stringify({ email: 'nobody@test.local', password: 'x'.repeat(passwordBytes) }),
  });
  return { status: response.status, json: await response.json() };
};

// High tier (untrusted input). Bug caught: a body size left to the library's defaults, which
// buffered up to 50 MB of an unsigned request and cut the connection (no answer) for a JSON body
// over 256 KB, or a limit set so low that a 200,000-character note (up to 800 KB) is refused.
test('a body past the limit is refused with 413 naming the limit; a large legitimate one is read', async () => {
  // 900 KB of JSON is past the library's old 256 KB limit and still under ours: it reaches the
  // sign-in handler, which answers 401 for an unknown email (not a size refusal)
  expect((await signInWithPasswordOf(900 * 1024)).status).toBe(401);

  // 413 comes from the library's Content-Length check, which allows 64 KB of headers on top of the
  // limit; a body only just over the limit is cut off by its parser instead, with no answer
  const refused = await signInWithPasswordOf(MAX_REQUEST_BODY_BYTES + 128 * 1024);
  expect(refused.status).toBe(413);
  expect(refused.json).toMatchObject({ error: expect.stringContaining('exceeds') });
});
