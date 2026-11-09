import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';

/*
 * The media listener (modules/images/media.ts) under the real sign-in (harness realAuth): the
 * hub_session cookie a sign-up sets, checked by the same function requireUser uses
 * (transport/hooks/auth.ts signedInBy). A file of its own because the harness swaps the sign-in
 * for a whole file.
 */

// A 1 x 1 PNG.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

let h: Harness;
let mediaUrl: string;
let closeMedia: () => Promise<void>;

beforeAll(async () => {
  h = await startHarness({ realAuth: true });
  const { startMediaListener } = await import('../modules/images/media');
  const media = await startMediaListener(0);
  mediaUrl = `http://127.0.0.1:${media.port}/api/v1/media`;
  closeMedia = media.close;
});

afterAll(async () => {
  await closeMedia();
  await h.stop();
});

describe('the media routes under the real sign-in', () => {
  // High tier (authentication). Bug caught: the media listener reading the cookie another way than
  // the app does (a session the app honours refused here, or one it refuses served here), or
  // still serving an image once its browser signed out.
  test('take the hub_session cookie the app takes, and nothing after sign-out', async () => {
    const signup = await fetch(`${h.baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Ann',
        email: `${crypto.randomUUID()}@test.local`,
        password: 'correct horse battery',
      }),
    });
    expect(signup.status).toBe(201);
    const cookie = signup.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const { user } = (await signup.json()) as { user: { id: number } };
    const { sequelize } = await import('../database/models');
    const sessionId = crypto.randomUUID();
    await sequelize.query(
      `INSERT INTO "sessions" ("id", "accountId", "userId", "noProject", "createdAt", "updatedAt")
       SELECT $1, "id", $2, true, now(), now() FROM "accounts" WHERE "userId" = $2 LIMIT 1`,
      { bind: [sessionId, user.id] },
    );
    const headers = { cookie, origin: TEST_ORIGIN };
    const started = await fetch(`${h.baseUrl}/api/v1/sessions/${sessionId}/uploads`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'p.png', mime: 'image/png', bytes: PIXEL.length }),
    });
    expect(started.status).toBe(201);
    const { upload } = (await started.json()) as { upload: { id: string } };
    const put = await fetch(`${mediaUrl}/uploads/${upload.id}/chunk?offset=0`, {
      method: 'PUT',
      headers,
      body: PIXEL,
    });
    expect(put.status).toBe(200);
    const { image } = (await put.json()) as { image: { id: string } };
    const read = await fetch(`${mediaUrl}/images/${image.id}`, { headers: { cookie } });
    expect(read.status).toBe(200);
    expect(Buffer.from(await read.arrayBuffer()).equals(PIXEL)).toBe(true);
    expect((await fetch(`${mediaUrl}/images/${image.id}`)).status).toBe(401);
    const forged = await fetch(`${mediaUrl}/images/${image.id}`, {
      headers: { cookie: `hub_session=${'a'.repeat(43)}` },
    });
    expect(forged.status).toBe(401);
    const logout = await fetch(`${h.baseUrl}/api/v1/auth/logout`, { method: 'POST', headers });
    expect(logout.status).toBe(204);
    expect((await fetch(`${mediaUrl}/images/${image.id}`, { headers: { cookie } })).status).toBe(
      401,
    );
  });
});
