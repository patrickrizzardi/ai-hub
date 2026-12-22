import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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
import {
  SUBMISSIONS_PER_AUTHOR_MAX,
  SUBMISSIONS_PER_LINK_MAX,
  parseSubmission,
  storeSubmission,
  sweepInbox,
} from './inbox';
import { MARK_BODY_MAX_BYTES, WRITES_PER_WINDOW_MAX, forgetWriteTimes } from './marks';
import { createShareHandler } from './serve';
import type { ShareMarksSetting, ShareSnapshot } from './snapshot';

const WRITE_ID = 'WWWWWWWWWWWWWWWWWWWWWW';
const READ_ID = 'RRRRRRRRRRRRRRRRRRRRRR';
const PUBLIC_READ_ID = 'PPPPPPPPPPPPPPPPPPPPPP';
const HIDDEN_ID = 'HHHHHHHHHHHHHHHHHHHHHH';
const FRAME_ID = '11111111-1111-4111-8111-111111111111';
const POLICY = "default-src 'none'";
const HOST = 'share.test';
const PIN = { type: 'pin' as const, points: [{ x: 10, y: 20 }] };

const signing = newSigningKey('key-1');
const stranger = newSigningKey('key-1');
let dataDirectory = '';
let inboxDirectory = '';
let certs: CertsServer;
let handler: ReturnType<typeof createShareHandler>;

const snapshotOf = (
  linkId: string,
  setting: ShareMarksSetting,
  access: 'public' | 'email',
): ShareSnapshot => ({
  format: 1,
  linkId,
  access,
  emails: access === 'email' ? ['ann@example.co'] : [],
  expiresAt: null,
  title: 'Plan',
  artifactVersion: 3,
  versionMode: null,
  frames: [{ frameId: FRAME_ID, label: 'Page', contentSecurityPolicy: POLICY, html: '<p>x</p>' }],
  marks: {
    setting,
    items:
      setting === 'hidden'
        ? []
        : [{ frameId: FRAME_ID, number: 1, shape: PIN, comment: 'Chief says <b>fix</b>' }],
  },
});

const token = (email: string, key = signing): Record<string, string> => ({
  'cf-access-jwt-assertion': signToken(key, validClaims(email)),
});

const post = async (
  linkId: string,
  body: unknown,
  headers: Record<string, string> = {},
  prefix = 'e',
): Promise<Response> =>
  handler(
    new Request(`http://${HOST}/${prefix}/${linkId}/marks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: HOST, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );

const mark = { frame: 1, shape: PIN, comment: 'Looks off' };

const written = async (linkId: string): Promise<Array<string>> =>
  readdir(join(inboxDirectory, linkId)).catch(() => []);

beforeAll(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'hub-share-marks-data-'));
  inboxDirectory = await mkdtemp(join(tmpdir(), 'hub-share-marks-inbox-'));
  certs = startCertsServer([signing]);
  const saves: Array<[string, ShareMarksSetting, 'public' | 'email']> = [
    [WRITE_ID, 'write', 'email'],
    [READ_ID, 'read', 'email'],
    [PUBLIC_READ_ID, 'read', 'public'],
    [HIDDEN_ID, 'hidden', 'email'],
  ];
  for (const [linkId, setting, access] of saves) {
    await writeFile(
      join(dataDirectory, `${linkId}.json`),
      JSON.stringify(snapshotOf(linkId, setting, access)),
    );
  }
  handler = createShareHandler({
    dataDirectory,
    inboxDirectory,
    verifier: createAccessVerifier({
      teamDomain: TEAM_DOMAIN,
      audience: AUDIENCE,
      certsUrl: certs.url,
    }),
  });
});

beforeEach(async () => {
  forgetWriteTimes();
  await rm(inboxDirectory, { recursive: true, force: true });
  await mkdir(inboxDirectory, { recursive: true });
});

afterAll(async () => {
  certs.stop();
  await rm(dataDirectory, { recursive: true, force: true });
  await rm(inboxDirectory, { recursive: true, force: true });
});

describe('High: only a verified email on the list writes a mark, and as that email', () => {
  test('a missing, forged or off-list token writes nothing', async () => {
    expect((await post(WRITE_ID, mark)).status).toBe(401);
    expect((await post(WRITE_ID, mark, token('ann@example.co', stranger))).status).toBe(401);
    expect((await post(WRITE_ID, mark, token('mallory@example.co'))).status).toBe(403);
    expect(await written(WRITE_ID)).toEqual([]);
  });

  test('a share that is not on write takes no mark', async () => {
    expect((await post(READ_ID, mark, token('ann@example.co'))).status).toBe(404);
    expect((await post(HIDDEN_ID, mark, token('ann@example.co'))).status).toBe(404);
    expect((await post(PUBLIC_READ_ID, mark, {}, 's')).status).toBe(404);
    expect(await written(READ_ID)).toEqual([]);
    expect(await written(PUBLIC_READ_ID)).toEqual([]);
  });

  test('the stored mark carries the email of the token, never one the body claims', async () => {
    const response = await post(WRITE_ID, mark, token('Ann@Example.co'));
    expect(response.status).toBe(201);
    const names = await written(WRITE_ID);
    expect(names).toHaveLength(1);
    const stored = parseSubmission(
      await readFile(join(inboxDirectory, WRITE_ID, names[0] ?? ''), 'utf8'),
    );
    expect(stored.ok && stored.value).toMatchObject({
      email: 'ann@example.co',
      frameId: FRAME_ID,
      version: 3,
      comment: 'Looks off',
    });
    const forged = await post(
      WRITE_ID,
      { ...mark, email: 'ceo@example.co' },
      token('ann@example.co'),
    );
    expect(forged.status).toBe(400);
    expect(await written(WRITE_ID)).toHaveLength(1);
  });
});

describe('High: the internet-facing write is bounded', () => {
  test('a body past the size limit, a page that is not JSON, a foreign origin and a bad shape are refused', async () => {
    const ann = token('ann@example.co');
    const huge = JSON.stringify({ ...mark, comment: 'x'.repeat(MARK_BODY_MAX_BYTES) });
    expect((await post(WRITE_ID, huge, ann)).status).toBe(413);
    const noLength = new Request(`http://${HOST}/e/${WRITE_ID}/marks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: HOST, ...ann },
      body: new ReadableStream({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode(huge));
          controller.close();
        },
      }),
      duplex: 'half',
    } as RequestInit);
    expect((await handler(noLength)).status).toBe(413);
    expect((await post(WRITE_ID, mark, { ...ann, 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post(WRITE_ID, mark, { ...ann, origin: 'null' })).status).toBe(403);
    expect((await post(WRITE_ID, mark, { ...ann, origin: 'https://evil.test' })).status).toBe(403);
    expect((await post(WRITE_ID, mark, { ...ann, origin: `http://${HOST}` })).status).toBe(201);
    expect((await post(WRITE_ID, 'not json', ann)).status).toBe(400);
    expect(
      (await post(WRITE_ID, { ...mark, shape: { type: 'pin', points: [] } }, ann)).status,
    ).toBe(400);
    expect((await post(WRITE_ID, { ...mark, frame: 2 }, ann)).status).toBe(404);
    expect(await written(WRITE_ID)).toHaveLength(1);
  });

  test('one email gets at most a few marks a minute, and the inbox is capped per email and per link', async () => {
    const ann = token('ann@example.co');
    for (let sent = 0; sent < WRITES_PER_WINDOW_MAX; sent += 1) {
      expect((await post(WRITE_ID, mark, ann)).status).toBe(201);
    }
    expect((await post(WRITE_ID, mark, ann)).status).toBe(429);
    expect(await written(WRITE_ID)).toHaveLength(WRITES_PER_WINDOW_MAX);

    const submission = (email: string): Parameters<typeof storeSubmission>[1] => ({
      format: 1,
      linkId: READ_ID,
      email,
      guestId: null,
      guestName: null,
      frameId: FRAME_ID,
      version: 3,
      shape: { type: 'pin', points: [{ x: 1, y: 1 }] },
      comment: '',
      elementSelector: null,
      elementSnippet: null,
      createdAt: new Date(0).toISOString(),
    });
    for (let stored = 0; stored < SUBMISSIONS_PER_AUTHOR_MAX; stored += 1) {
      expect((await storeSubmission(inboxDirectory, submission('bob@example.co'))).ok).toBe(true);
    }
    expect(await storeSubmission(inboxDirectory, submission('bob@example.co'))).toEqual({
      ok: false,
      full: 'author',
    });
    for (let stored = SUBMISSIONS_PER_AUTHOR_MAX; stored < SUBMISSIONS_PER_LINK_MAX; stored += 1) {
      expect((await storeSubmission(inboxDirectory, submission(`u${stored}@example.co`))).ok).toBe(
        true,
      );
    }
    expect(await storeSubmission(inboxDirectory, submission('new@example.co'))).toEqual({
      ok: false,
      full: 'link',
    });
  });
});

describe("Medium: what a viewer reads of Chief's marks", () => {
  test('read and write shares answer the frozen marks by frame number, a hidden share answers 404', async () => {
    const asked = async (
      linkId: string,
      prefix: string,
      headers: Record<string, string>,
    ): Promise<Response> =>
      handler(new Request(`http://${HOST}/${prefix}/${linkId}/marks`, { headers }));
    const email = await asked(READ_ID, 'e', token('ann@example.co'));
    expect(email.status).toBe(200);
    expect(email.headers.get('content-type')).toContain('application/json');
    expect(await email.json()).toEqual({
      setting: 'read',
      viewer: { kind: 'verified', email: 'ann@example.co' },
      marks: [
        {
          source: 'owner',
          author: 'owner',
          authorName: null,
          mine: false,
          email: null,
          number: 1,
          frame: 1,
          shape: PIN,
          comment: 'Chief says <b>fix</b>',
          elementSelector: null,
          elementSnippet: null,
        },
      ],
    });
    expect((await asked(PUBLIC_READ_ID, 's', {})).status).toBe(200);
    expect((await asked(WRITE_ID, 'e', token('ann@example.co'))).status).toBe(200);
    expect((await asked(HIDDEN_ID, 'e', token('ann@example.co'))).status).toBe(404);
    expect((await asked(READ_ID, 'e', {})).status).toBe(401);
  });
});

describe('High: what a viewer sees of other viewers marks', () => {
  const submission = (
    linkId: string,
    email: string,
    overrides: Partial<Parameters<typeof storeSubmission>[1]> = {},
  ): Parameters<typeof storeSubmission>[1] => ({
    format: 1,
    linkId,
    email,
    guestId: null,
    guestName: null,
    frameId: FRAME_ID,
    version: 3,
    shape: PIN,
    comment: `From ${email}`,
    elementSelector: null,
    elementSnippet: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  });

  const commentsOf = async (response: Response): Promise<Array<string>> =>
    ((await response.json()) as { marks: Array<{ comment: string }> }).marks.map(
      (entry) => entry.comment,
    );

  test('read and write shares show an on-list viewer mark with its email; off-list, old-version and unknown-frame marks, and a public share, show none', async () => {
    for (const linkId of [READ_ID, WRITE_ID]) {
      await storeSubmission(inboxDirectory, submission(linkId, 'ann@example.co'));
      await storeSubmission(inboxDirectory, submission(linkId, 'mallory@example.co'));
      await storeSubmission(
        inboxDirectory,
        submission(linkId, 'ann@example.co', { version: 2, comment: 'old version' }),
      );
      await storeSubmission(
        inboxDirectory,
        submission(linkId, 'ann@example.co', {
          frameId: '22222222-2222-4222-8222-222222222222',
          comment: 'other frame',
        }),
      );
      const response = await handler(
        new Request(`http://${HOST}/e/${linkId}/marks`, { headers: token('ann@example.co') }),
      );
      const body = (await response.json()) as { marks: Array<Record<string, unknown>> };
      expect(body.marks.map((entry) => entry['source'])).toEqual(['owner', 'external']);
      expect(body.marks[1]).toMatchObject({
        email: 'ann@example.co',
        frame: 1,
        number: null,
        comment: 'From ann@example.co',
      });
    }
    await storeSubmission(inboxDirectory, submission(PUBLIC_READ_ID, 'ann@example.co'));
    const publicResponse = await handler(new Request(`http://${HOST}/s/${PUBLIC_READ_ID}/marks`));
    expect(await commentsOf(publicResponse)).toEqual(['Chief says <b>fix</b>']);
  });

  // Bug: the viewer cannot find the element again (the list drops the selector and snippet) or
  // trusts an anchor that is not a point, so a mark stays at the old page px or moves to NaN.
  test('an anchored mark comes back with its anchor, selector and snippet; a malformed anchor is refused', async () => {
    const ann = token('ann@example.co');
    const anchored = { ...PIN, anchor: { x: 192, y: 24 } };
    expect(
      (
        await post(
          WRITE_ID,
          { ...mark, shape: anchored, elementSelector: 'h2.ph', elementSnippet: 'Insights' },
          ann,
        )
      ).status,
    ).toBe(201);
    expect(
      (await post(WRITE_ID, { ...mark, shape: { ...PIN, anchor: { x: 'left', y: 1 } } }, ann))
        .status,
    ).toBe(400);
    const listedBody = (await (
      await handler(new Request(`http://${HOST}/e/${WRITE_ID}/marks`, { headers: ann }))
    ).json()) as { marks: Array<Record<string, unknown>> };
    expect(listedBody.marks[1]).toMatchObject({
      source: 'external',
      shape: anchored,
      elementSelector: 'h2.ph',
      elementSnippet: 'Insights',
    });
  });

  test('newest comes last, bad files are skipped, and an unreadable inbox answers 503', async () => {
    const earlier = new Date(Date.now() - 60_000).toISOString();
    await storeSubmission(
      inboxDirectory,
      submission(READ_ID, 'ann@example.co', { comment: 'newer' }),
    );
    await storeSubmission(
      inboxDirectory,
      submission(READ_ID, 'ann@example.co', { comment: 'older', createdAt: earlier }),
    );
    await writeFile(join(inboxDirectory, READ_ID, `${'0'.repeat(16)}-${'A'.repeat(22)}.json`), '{');
    const ask = async (): Promise<Response> =>
      handler(
        new Request(`http://${HOST}/e/${READ_ID}/marks`, { headers: token('ann@example.co') }),
      );
    expect(await commentsOf(await ask())).toEqual(['Chief says <b>fix</b>', 'older', 'newer']);
    await rm(join(inboxDirectory, READ_ID), { recursive: true });
    await writeFile(join(inboxDirectory, READ_ID), 'not a folder');
    expect((await ask()).status).toBe(503);
  });
});

describe('Medium: the inbox sweep', () => {
  test('removes the folder of a link that has no snapshot and keeps the rest', async () => {
    await mkdir(join(inboxDirectory, WRITE_ID));
    await mkdir(join(inboxDirectory, 'GONEGONEGONEGONEGONEGO'));
    const removed = await sweepInbox(inboxDirectory, async (linkId) => linkId === WRITE_ID);
    expect(removed).toBe(1);
    expect(await readdir(inboxDirectory)).toEqual([WRITE_ID]);
  });
});
