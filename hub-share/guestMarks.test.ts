import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
import { GUEST_NAME_MAX } from './author';
import { parseSubmission } from './inbox';
import { IP_WRITES_PER_WINDOW_MAX, WRITES_PER_WINDOW_MAX, forgetWriteTimes } from './marks';
import { createShareHandler } from './serve';
import type { ShareMarksSetting, ShareSnapshot } from './snapshot';

const WRITE_ID = 'GGGGGGGGGGGGGGGGGGGGGG';
const READ_ID = 'RRRRRRRRRRRRRRRRRRRRRR';
const HIDDEN_ID = 'HHHHHHHHHHHHHHHHHHHHHH';
const EMAIL_ID = 'EEEEEEEEEEEEEEEEEEEEEE';
const FRAME_ID = '11111111-1111-4111-8111-111111111111';
const HOST = 'share.test';
const PIN = { type: 'pin' as const, points: [{ x: 10, y: 20 }] };
const MOVED = { type: 'pin' as const, points: [{ x: 70, y: 80 }] };
const ANN_GUEST = 'annGuestIdannGuestId1234';
const BOB_GUEST = 'bobGuestIdbobGuestId1234';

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
  frames: [
    {
      frameId: FRAME_ID,
      label: 'Page',
      contentSecurityPolicy: "default-src 'none'",
      html: '<p>x</p>',
    },
  ],
  marks: {
    setting,
    items:
      setting === 'hidden'
        ? []
        : [{ frameId: FRAME_ID, number: 1, shape: PIN, comment: 'Chief says fix' }],
  },
});

const cookieOf = (email: string, key = signing): Record<string, string> => ({
  cookie: `theme=dark; CF_Authorization=${signToken(key, validClaims(email))}`,
});

const guest = (guestId: string, ip = '203.0.113.7'): Record<string, string> => ({
  'x-guest-id': guestId,
  'cf-connecting-ip': ip,
});

const request = async (
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<Response> =>
  handler(
    new Request(`http://${HOST}${path}`, {
      method,
      headers: {
        host: HOST,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? null : JSON.stringify(body),
    }),
  );

const addMark = async (
  headers: Record<string, string>,
  body: Record<string, unknown> = {},
  linkId = WRITE_ID,
): Promise<Response> =>
  request('POST', `/s/${linkId}/marks`, headers, {
    frame: 1,
    shape: PIN,
    comment: 'Looks off',
    guestName: 'Ann',
    ...body,
  });

const idOf = async (response: Response): Promise<string> => {
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
};

interface Listed {
  setting: string;
  viewer: { kind: string; email: string | null };
  marks: Array<Record<string, unknown>>;
}

const list = async (headers: Record<string, string>, linkId = WRITE_ID): Promise<Listed> =>
  (await (await request('GET', `/s/${linkId}/marks`, headers)).json()) as Listed;

const storedFiles = async (linkId = WRITE_ID): Promise<Array<string>> =>
  (await readdir(join(inboxDirectory, linkId)).catch(() => [])).filter(
    (name) => !name.endsWith('.event.json'),
  );

const storedMark = async (linkId = WRITE_ID) => {
  const [name = ''] = await storedFiles(linkId);
  const parsed = parseSubmission(await readFile(join(inboxDirectory, linkId, name), 'utf8'));
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
};

beforeAll(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'hub-share-guest-data-'));
  inboxDirectory = await mkdtemp(join(tmpdir(), 'hub-share-guest-inbox-'));
  certs = startCertsServer([signing]);
  const saves: Array<[string, ShareMarksSetting, 'public' | 'email']> = [
    [WRITE_ID, 'write', 'public'],
    [READ_ID, 'read', 'public'],
    [HIDDEN_ID, 'hidden', 'public'],
    [EMAIL_ID, 'write', 'email'],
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
  certs.setBroken(false);
  await rm(inboxDirectory, { recursive: true, force: true });
  await mkdir(inboxDirectory, { recursive: true });
});

afterAll(async () => {
  certs.stop();
  await rm(dataDirectory, { recursive: true, force: true });
  await rm(inboxDirectory, { recursive: true, force: true });
});

describe('High: a guest writes under a typed name and a browser guest id, and nothing else', () => {
  test('the mark is stored with the name and id and no email; read and hidden shares take none', async () => {
    const id = await idOf(await addMark(guest(ANN_GUEST), { guestName: '  Ann   Lee ' }));
    expect(await storedMark()).toMatchObject({
      email: null,
      guestId: ANN_GUEST,
      guestName: 'Ann Lee',
      id,
    });
    expect((await addMark(guest(ANN_GUEST), {}, READ_ID)).status).toBe(404);
    expect((await addMark(guest(ANN_GUEST), {}, HIDDEN_ID)).status).toBe(404);
    expect(await storedFiles(READ_ID)).toEqual([]);
  });

  const refusals: Array<[string, Record<string, string>, Record<string, unknown>]> = [
    ['no guest id', {}, {}],
    ['a guest id that is too short', { 'x-guest-id': 'short' }, {}],
    ['a guest id with a slash', { 'x-guest-id': `${'a'.repeat(21)}/` }, {}],
    ['no name', guest(ANN_GUEST), { guestName: undefined }],
    ['a blank name', guest(ANN_GUEST), { guestName: '   ' }],
    ['a name that is not text', guest(ANN_GUEST), { guestName: 42 }],
    ['a name past the limit', guest(ANN_GUEST), { guestName: 'x'.repeat(GUEST_NAME_MAX + 1) }],
    ['a name with a control character', guest(ANN_GUEST), { guestName: 'An\u0007n' }],
    ['a name with a right-to-left override', guest(ANN_GUEST), { guestName: 'Ann‮gnp' }],
    ['an email claimed in the body', guest(ANN_GUEST), { email: 'ceo@example.co' }],
  ];
  for (const [title, headers, body] of refusals) {
    test(`refuses ${title} with 400 and stores nothing`, async () => {
      expect((await addMark(headers, body)).status).toBe(400);
      expect(await storedFiles()).toEqual([]);
    });
  }

  test('a name of exactly the limit is taken', async () => {
    expect(
      (await addMark(guest(ANN_GUEST), { guestName: 'x'.repeat(GUEST_NAME_MAX) })).status,
    ).toBe(201);
  });
});

describe('High: a valid Access cookie on /s/ is the identity, any other cookie is a guest', () => {
  test('a verified visitor is stored under their email and the typed name is ignored', async () => {
    await idOf(await addMark({ ...cookieOf('Dana.K@Example.co'), ...guest(ANN_GUEST) }));
    expect(await storedMark()).toMatchObject({
      email: 'dana.k@example.co',
      guestId: null,
      guestName: null,
    });
  });

  test('a verified visitor needs no guest id and no name', async () => {
    const response = await request('POST', `/s/${WRITE_ID}/marks`, cookieOf('dana@example.co'), {
      frame: 1,
      shape: PIN,
    });
    expect(response.status).toBe(201);
  });

  test('a forged cookie or an unusable one writes as a guest, never as the email it claims', async () => {
    await idOf(await addMark({ ...cookieOf('ceo@example.co', stranger), ...guest(ANN_GUEST) }));
    await idOf(await addMark({ cookie: 'CF_Authorization=garbage', ...guest(BOB_GUEST) }));
    const stored = await Promise.all(
      (await storedFiles()).map(async (name) => {
        const parsed = parseSubmission(
          await readFile(join(inboxDirectory, WRITE_ID, name), 'utf8'),
        );
        return parsed.ok ? parsed.value.email : 'unparsed';
      }),
    );
    expect(stored).toEqual([null, null]);
  });

  test('when the Access keys cannot be fetched a write answers 503, while a read still answers as a guest', async () => {
    const deaf = createShareHandler({
      dataDirectory,
      inboxDirectory,
      verifier: createAccessVerifier({
        teamDomain: TEAM_DOMAIN,
        audience: AUDIENCE,
        certsUrl: certs.url,
      }),
    });
    certs.setBroken(true);
    const headers = { ...cookieOf('dana@example.co'), ...guest(ANN_GUEST), host: HOST };
    const body = JSON.stringify({ frame: 1, shape: PIN, guestName: 'Ann' });
    const written = await deaf(
      new Request(`http://${HOST}/s/${WRITE_ID}/marks`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body,
      }),
    );
    expect(written.status).toBe(503);
    expect(await storedFiles()).toEqual([]);
    const read = await deaf(new Request(`http://${HOST}/s/${WRITE_ID}/marks`, { headers }));
    expect(((await read.json()) as Listed).viewer).toEqual({ kind: 'guest', email: null });
  });
});

describe('High: only the author edits, deletes and undoes a mark', () => {
  const change = async (
    headers: Record<string, string>,
    method: 'PATCH' | 'DELETE' | 'POST',
    markId: string,
    options: { body?: unknown; undelete?: boolean } = {},
  ): Promise<Response> =>
    request(
      method,
      `/s/${WRITE_ID}/marks/${markId}${options.undelete === true ? '/undelete' : ''}`,
      headers,
      options.body,
    );

  const attempts: Array<[string, 'PATCH' | 'DELETE' | 'POST', boolean, unknown]> = [
    ['edit', 'PATCH', false, { comment: 'Hijacked' }],
    ['delete', 'DELETE', false, undefined],
    ['undelete', 'POST', true, undefined],
  ];

  for (const [title, method, undelete, body] of attempts) {
    test(`another guest, and a verified visitor, cannot ${title} a guest's mark; a guest cannot ${title} a verified mark`, async () => {
      const guestsMark = await idOf(await addMark(guest(ANN_GUEST)));
      const verifiedMark = await idOf(await addMark(cookieOf('dana@example.co')));
      const options = { body, undelete };
      expect((await change(guest(BOB_GUEST), method, guestsMark, options)).status).toBe(403);
      expect((await change(cookieOf('dana@example.co'), method, guestsMark, options)).status).toBe(
        403,
      );
      expect((await change(guest(ANN_GUEST), method, verifiedMark, options)).status).toBe(403);
      expect((await change(guest(BOB_GUEST), method, verifiedMark, options)).status).toBe(403);
      const events = (await readdir(join(inboxDirectory, WRITE_ID))).filter((name) =>
        name.endsWith('.event.json'),
      );
      expect(events).toEqual([]);
    });
  }

  test('the author edits, deletes and undoes, and sees their own text at once', async () => {
    const markId = await idOf(await addMark(guest(ANN_GUEST)));
    const edited = await change(guest(ANN_GUEST), 'PATCH', markId, {
      body: { comment: 'Better words', shape: MOVED },
    });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({
      id: markId,
      comment: 'Better words',
      shape: MOVED,
    });
    expect((await list(guest(ANN_GUEST))).marks[1]).toMatchObject({
      comment: 'Better words',
      mine: true,
    });
    expect((await change(guest(ANN_GUEST), 'DELETE', markId)).status).toBe(200);
    expect((await list(guest(ANN_GUEST))).marks).toHaveLength(1);
    expect((await change(guest(ANN_GUEST), 'POST', markId, { undelete: true })).status).toBe(200);
    expect((await list(guest(ANN_GUEST))).marks).toHaveLength(2);
  });

  test('a delete and its undelete stamped in the same millisecond still fold in the order they were made', async () => {
    const frozen = createShareHandler({
      dataDirectory,
      inboxDirectory,
      now: () => Date.parse('2026-12-31T01:46:31.000Z'),
      verifier: createAccessVerifier({
        teamDomain: TEAM_DOMAIN,
        audience: AUDIENCE,
        certsUrl: certs.url,
      }),
    });
    const sameMillisecond = async (
      headers: Record<string, string>,
      method: string,
      path: string,
      body?: unknown,
    ): Promise<Response> =>
      frozen(
        new Request(`http://${HOST}/s/${WRITE_ID}${path}`, {
          method,
          headers: {
            host: HOST,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...headers,
          },
          body: body === undefined ? null : JSON.stringify(body),
        }),
      );
    const authors = Array.from({ length: 12 }, (_, index) => ({
      headers: guest(
        `undoGuestId${String(index).padStart(2, '0')}undoGuest`,
        `203.0.113.${index + 20}`,
      ),
    }));
    const restored = await Promise.all(
      authors.map(async ({ headers }) => {
        const created = await sameMillisecond(headers, 'POST', '/marks', {
          frame: 1,
          shape: PIN,
          guestName: 'Ann',
        });
        const markId = await idOf(created);
        expect((await sameMillisecond(headers, 'DELETE', `/marks/${markId}`)).status).toBe(200);
        expect((await sameMillisecond(headers, 'POST', `/marks/${markId}/undelete`)).status).toBe(
          200,
        );
        const listed = (await (await sameMillisecond(headers, 'GET', '/marks')).json()) as Listed;
        return listed.marks.some((mark) => mark['id'] === markId);
      }),
    );
    expect(restored).toEqual(authors.map(() => true));
  });

  test('a verified author edits their own mark', async () => {
    const markId = await idOf(await addMark(cookieOf('dana@example.co')));
    expect(
      (await change(cookieOf('dana@example.co'), 'PATCH', markId, { body: { comment: 'Mine' } }))
        .status,
    ).toBe(200);
  });

  test('a change without a guest id is 400 and an unknown mark is 404', async () => {
    const markId = await idOf(await addMark(guest(ANN_GUEST)));
    expect((await change({}, 'DELETE', markId)).status).toBe(400);
    expect(
      (await change(guest(ANN_GUEST), 'DELETE', `${'0'.repeat(16)}-${'A'.repeat(22)}`)).status,
    ).toBe(404);
  });
});

describe('High: what a visitor reads of the other visitors marks', () => {
  test('names and verified ticks show, the guest id and any other email never do', async () => {
    await idOf(await addMark(guest(ANN_GUEST), { comment: 'Ann says' }));
    await idOf(
      await addMark({ ...cookieOf('dana.kowalski@northwind-legal.com') }, { comment: 'Dana says' }),
    );
    const asBob = await list(guest(BOB_GUEST));
    expect(asBob.viewer).toEqual({ kind: 'guest', email: null });
    const rows = asBob.marks.map((entry) => [
      entry['source'],
      entry['author'],
      entry['authorName'],
      entry['email'],
      entry['mine'],
      entry['id'],
    ]);
    expect(rows[0]).toEqual(['owner', 'owner', null, null, false, undefined]);
    expect(rows).toHaveLength(3);
    expect(rows.slice(1)).toEqual(
      expect.arrayContaining([
        ['external', 'guest', 'Ann', null, false, null],
        ['external', 'verified', 'd…@northwind-legal.com', null, false, null],
      ]),
    );
    const text = JSON.stringify(asBob);
    expect(text).not.toContain(ANN_GUEST);
    expect(text).not.toContain('kowalski');
  });

  test('a visitor gets their own mark ids, and a verified visitor their own email', async () => {
    const annsMark = await idOf(await addMark(guest(ANN_GUEST)));
    const danasMark = await idOf(await addMark(cookieOf('dana@example.co')));
    const asAnn = await list(guest(ANN_GUEST));
    expect(
      asAnn.marks.filter((entry) => entry['mine'] === true).map((entry) => entry['id']),
    ).toEqual([annsMark]);
    const asDana = await list(cookieOf('dana@example.co'));
    expect(asDana.viewer).toEqual({ kind: 'verified', email: 'dana@example.co' });
    expect(asDana.marks.filter((entry) => entry['mine'] === true)).toMatchObject([
      { id: danasMark, email: 'dana@example.co', authorName: 'd…@example.co' },
    ]);
  });

  test('a public read share shows only Chief marks, a hidden one 404, and the page says who is writing', async () => {
    await idOf(await addMark(guest(ANN_GUEST)));
    await storeBesideRead();
    expect((await list({}, READ_ID)).marks).toHaveLength(1);
    expect((await request('GET', `/s/${HIDDEN_ID}/marks`, {})).status).toBe(404);
    const asGuest = await (await request('GET', `/s/${WRITE_ID}`, guest(ANN_GUEST))).text();
    expect(asGuest).toContain('data-identity="guest"');
    expect(asGuest).not.toContain('data-email');
    const asVerified = await (
      await request('GET', `/s/${WRITE_ID}`, cookieOf('dana@example.co'))
    ).text();
    expect(asVerified).toContain('data-identity="verified"');
    expect(asVerified).toContain('data-email="dana@example.co"');
  });
});

const storeBesideRead = async (): Promise<void> => {
  const [name = ''] = await storedFiles();
  await mkdir(join(inboxDirectory, READ_ID), { recursive: true });
  await writeFile(
    join(inboxDirectory, READ_ID, name),
    (await readFile(join(inboxDirectory, WRITE_ID, name), 'utf8')).replace(WRITE_ID, READ_ID),
  );
};

describe('High: the open link is bounded by guest id and by IP', () => {
  test('one guest gets a few marks a minute', async () => {
    for (let sent = 0; sent < WRITES_PER_WINDOW_MAX; sent += 1) {
      expect((await addMark(guest(ANN_GUEST))).status).toBe(201);
    }
    expect((await addMark(guest(ANN_GUEST))).status).toBe(429);
  });

  test('a new guest id every time does not get past the IP limit, and another IP is not held by it', async () => {
    for (let sent = 0; sent < IP_WRITES_PER_WINDOW_MAX; sent += 1) {
      const churned = `${String(sent).padStart(2, '0')}${'x'.repeat(22)}`;
      expect((await addMark(guest(churned))).status).toBe(201);
    }
    expect((await addMark(guest('freshGuestIdfreshGuestId1'))).status).toBe(429);
    expect((await addMark(guest('otherPersonotherPerson1234', '198.51.100.9'))).status).toBe(201);
  });
});

describe('High: an email share is unchanged', () => {
  test('a guest id and name get a visitor no further than the Access check', async () => {
    expect((await addMark(guest(ANN_GUEST), {}, EMAIL_ID)).status).toBe(404);
    expect(
      (
        await request('POST', `/e/${EMAIL_ID}/marks`, guest(ANN_GUEST), {
          frame: 1,
          shape: PIN,
        })
      ).status,
    ).toBe(401);
    expect(await storedFiles(EMAIL_ID)).toEqual([]);
  });

  test('a signed-in guest id on an email share still writes as the verified email', async () => {
    const response = await request(
      'POST',
      `/e/${EMAIL_ID}/marks`,
      {
        'cf-access-jwt-assertion': signToken(signing, validClaims('ann@example.co')),
        ...guest(BOB_GUEST),
      },
      { frame: 1, shape: PIN, guestName: 'Bob' },
    );
    expect(response.status).toBe(201);
    expect(await storedMark(EMAIL_ID)).toMatchObject({ email: 'ann@example.co', guestId: null });
  });
});

describe('High: an inbox file claims one identity', () => {
  const base = {
    format: 1,
    id: `${'a'.repeat(16)}-${'B'.repeat(22)}`,
    linkId: WRITE_ID,
    frameId: FRAME_ID,
    version: 3,
    shape: PIN,
    comment: '',
    elementSelector: null,
    elementSnippet: null,
    createdAt: new Date(0).toISOString(),
  };
  const files: Array<[string, Record<string, unknown>, boolean]> = [
    ['an email alone', { email: 'a@b.co' }, true],
    ['a guest id and name', { guestId: ANN_GUEST, guestName: 'Ann' }, true],
    ['an email with a guest id', { email: 'a@b.co', guestId: ANN_GUEST, guestName: 'Ann' }, false],
    ['an email with a name', { email: 'a@b.co', guestName: 'Ann' }, false],
    ['a guest id with no name', { guestId: ANN_GUEST }, false],
    ['a name with no guest id', { guestName: 'Ann' }, false],
    ['a bad guest id', { guestId: 'short', guestName: 'Ann' }, false],
    ['no identity', {}, false],
    ['an empty email', { email: '' }, false],
  ];
  for (const [title, identity, accepted] of files) {
    test(`${accepted ? 'accepts' : 'rejects'} ${title}`, () => {
      expect(parseSubmission(JSON.stringify({ ...base, ...identity })).ok).toBe(accepted);
    });
  }
});
