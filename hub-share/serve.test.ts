import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccessVerifier } from './access';
import {
  AUDIENCE,
  TEAM_DOMAIN,
  newSigningKey,
  signToken,
  startCertsServer,
  validClaims,
} from './accessTestKit';
import type { CertsServer } from './accessTestKit';
import { createShareHandler } from './serve';
import type { ShareSnapshot } from './snapshot';

const PUBLIC_ID = 'PPPPPPPPPPPPPPPPPPPPPP';
const EMAIL_ID = 'EEEEEEEEEEEEEEEEEEEEEE';
const EXPIRED_ID = 'XXXXXXXXXXXXXXXXXXXXXX';
const MANY_ID = 'MMMMMMMMMMMMMMMMMMMMMM';
const POLICY = "default-src 'none'; script-src 'unsafe-inline'";

const snapshot = (
  fields: Partial<ShareSnapshot> & Pick<ShareSnapshot, 'linkId'>,
): ShareSnapshot => ({
  format: 1,
  access: 'public',
  emails: [],
  expiresAt: null,
  title: 'A title',
  artifactVersion: 1,
  frames: [{ label: 'Page', contentSecurityPolicy: POLICY, html: '<p>frozen page</p>' }],
  ...fields,
});

const signing = newSigningKey('key-1');
let directory = '';
let certs: CertsServer;
let handler: ReturnType<typeof createShareHandler>;
let handlerWithoutAccess: ReturnType<typeof createShareHandler>;

const save = async (value: ShareSnapshot): Promise<void> => {
  await writeFile(join(directory, `${value.linkId}.json`), JSON.stringify(value));
};

const get = async (
  path: string,
  headers: Record<string, string> = {},
  serve = handler,
): Promise<Response> => serve(new Request(`http://share.test${path}`, { headers }));

const accessHeader = (email: string): Record<string, string> => ({
  'cf-access-jwt-assertion': signToken(signing, validClaims(email)),
});

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hub-share-test-'));
  certs = startCertsServer([signing]);
  await save(snapshot({ linkId: PUBLIC_ID }));
  await save(snapshot({ linkId: EMAIL_ID, access: 'email', emails: ['ann@example.co'] }));
  await save(
    snapshot({ linkId: EXPIRED_ID, expiresAt: new Date(Date.now() - 1000).toISOString() }),
  );
  await save(
    snapshot({
      linkId: MANY_ID,
      frames: [
        { label: 'One <b>', contentSecurityPolicy: POLICY, html: '<p>first</p>' },
        { label: 'Two', contentSecurityPolicy: POLICY, html: '<p>second</p>' },
      ],
    }),
  );
  handler = createShareHandler({
    dataDirectory: directory,
    verifier: createAccessVerifier({
      teamDomain: TEAM_DOMAIN,
      audience: AUDIENCE,
      certsUrl: certs.url,
    }),
  });
  handlerWithoutAccess = createShareHandler({ dataDirectory: directory, verifier: null });
});

afterAll(async () => {
  certs.stop();
  await rm(directory, { recursive: true, force: true });
});

describe('High: a share is served only to who it was made for', () => {
  test('a public share is served at /s with its policy as a header and sandboxed', async () => {
    const response = await get(`/s/${PUBLIC_ID}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<p>frozen page</p>');
    expect(response.headers.get('content-security-policy')).toBe(
      `${POLICY}; sandbox allow-scripts`,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('an email share refuses a request with no token (401)', async () => {
    expect((await get(`/e/${EMAIL_ID}`)).status).toBe(401);
  });

  test('an email share refuses a signed-in email that is not on its list (403)', async () => {
    const response = await get(`/e/${EMAIL_ID}`, accessHeader('mallory@example.co'));
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('frozen page');
  });

  test('an email share serves an email on its list, whatever the case', async () => {
    const response = await get(`/e/${EMAIL_ID}`, accessHeader('Ann@Example.CO'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<p>frozen page</p>');
  });

  test('an email share answers 503 when Access is not set up', async () => {
    expect(
      (await get(`/e/${EMAIL_ID}`, accessHeader('ann@example.co'), handlerWithoutAccess)).status,
    ).toBe(503);
  });

  test('a share answers only under the path of its own mode', async () => {
    expect((await get(`/e/${PUBLIC_ID}`)).status).toBe(404);
    expect((await get(`/s/${EMAIL_ID}`, accessHeader('ann@example.co'))).status).toBe(404);
  });

  test('an expired share, an unknown id and a path that is not a link are 404', async () => {
    for (const path of [
      `/s/${EXPIRED_ID}`,
      '/s/ZZZZZZZZZZZZZZZZZZZZZZ',
      '/s/short',
      '/s/../etc/passwd',
      `/s/${PUBLIC_ID}/0/x`,
      '/',
    ]) {
      expect((await get(path)).status).toBe(404);
    }
  });

  test('only GET and HEAD are served', async () => {
    const response = await handler(
      new Request(`http://share.test/s/${PUBLIC_ID}`, { method: 'POST' }),
    );
    expect(response.status).toBe(405);
  });
});

describe('Medium: an artifact with several frames', () => {
  test('lists its frames, escaped, and serves each by number', async () => {
    const index = await (await get(`/s/${MANY_ID}`)).text();
    expect(index).toContain(`href="/s/${MANY_ID}/2"`);
    expect(index).toContain('One &lt;b&gt;');
    expect(await (await get(`/s/${MANY_ID}/2`)).text()).toBe('<p>second</p>');
    expect((await get(`/s/${MANY_ID}/3`)).status).toBe(404);
  });
});
