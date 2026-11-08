import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import type { Sequelize } from 'sequelize';
import type { SignInSession } from '../modules/auth/sessions';
import { afterSessionRead, msUntilCheck } from '../transport/ws/register';
import { freePort, openSocket, startHarness, TEST_ORIGIN, upgradeStatus } from './harness';
import type { Harness } from './harness';

/*
 * Signing up, in and out (transport/http/auth.ts, modules/auth) with the real sign-in hook, the real
 * hub_session cookie and a real database, through the real HTTP layer. High tier (authentication)
 * throughout. Bcrypt runs at cost 4 here (the harness's bcryptCost); the one test of the stored
 * hash calls the module with no cost, which is production's.
 *
 * Past the usual eight tests for one unit: each test below locks a separate contract the sign-in
 * work names (the round trip, the one answer for unknown email and wrong password, case folding,
 * the signup race, the field messages, expiry, renewal and its cap, forged tokens, what is stored,
 * the cookie's attributes, the cross-site check, the websocket and its end, a protected route), and
 * none of them is a branch of another. Run with the compose stack up: see harness.ts.
 */

let h: Harness;
let sequelize: Sequelize;

const PASSWORD = 'correct horse battery';
const DAY = 24 * 60 * 60;

beforeAll(async () => {
  h = await startHarness({ realAuth: true });
  ({ sequelize } = await import('../database/models'));
});

afterAll(async () => {
  await h.stop();
});

interface Answer {
  status: number;
  // oxlint-disable-next-line typescript/no-explicit-any -- tests assert on whatever shape came back
  json: any;
  setCookie: Array<string>;
}

// A request as a browser on the hub client's page would send it, unless told otherwise.
const send = async (
  method: string,
  path: string,
  {
    body,
    cookie,
    origin = TEST_ORIGIN,
    host,
  }: { body?: unknown; cookie?: string; origin?: string | null; host?: string } = {},
): Promise<Answer> => {
  const response = await fetch(`${h.baseUrl}/api/v1${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(origin === null ? {} : { origin }),
      ...(cookie === undefined ? {} : { cookie }),
      ...(host === undefined ? {} : { host }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- JSON.parse is any, and so is json
    json: text === '' ? undefined : JSON.parse(text),
    setCookie: response.headers.getSetCookie(),
  };
};

// The `hub_session=<token>` pair a Set-Cookie carries, ready to send back as a Cookie header.
const cookieOf = (answer: Answer): string => {
  const pair = answer.setCookie.find((line) => line.startsWith('hub_session='))?.split(';')[0];
  if (pair === undefined) throw new Error(`no session cookie in ${JSON.stringify(answer)}`);
  return pair;
};

const tokenOf = (cookie: string): string => cookie.slice('hub_session='.length);

const newEmail = (): string => `${crypto.randomUUID()}@test.local`;

const signUp = async (
  email = newEmail(),
): Promise<{ email: string; cookie: string; id: number }> => {
  const answer = await send('POST', '/auth/signup', {
    body: { name: 'Ann', email, password: PASSWORD },
  });
  expect(answer.status).toBe(201);
  return { email, cookie: cookieOf(answer), id: answer.json.user.id };
};

const query = async <T extends object>(sql: string, bind: Array<unknown>): Promise<Array<T>> =>
  sequelize.query<T>(sql, { bind, type: QueryTypes.SELECT });

describe('signing up, in and out', () => {
  // Bug caught: any step of the round trip broken (no cookie set, a cookie the hook does not
  // honour, a user with no Claude account so every session fails, logout that leaves the session
  // alive or the cookie in the browser).
  test('signup, login and /me all name the user, and after logout /me is 401', async () => {
    const email = newEmail();
    const signup = await send('POST', '/auth/signup', {
      body: { name: '  Ann Lee ', email, password: PASSWORD },
    });
    expect(signup.status).toBe(201);
    const user = { id: signup.json.user.id, name: 'Ann Lee', email };
    expect(signup.json).toEqual({ user });
    expect(
      await query(`SELECT "name", "isDefault", "secretId" FROM "accounts" WHERE "userId" = $1`, [
        user.id,
      ]),
    ).toEqual([{ name: 'Claude', isDefault: true, secretId: null }]);
    expect((await send('GET', '/auth/me', { cookie: cookieOf(signup) })).json).toEqual({ user });

    const login = await send('POST', '/auth/login', { body: { email, password: PASSWORD } });
    expect(login.status).toBe(200);
    expect(login.json).toEqual({ user });
    const cookie = cookieOf(login);
    expect((await send('GET', '/auth/me', { cookie })).json).toEqual({ user });

    const logout = await send('POST', '/auth/logout', { cookie });
    expect(logout.status).toBe(204);
    expect(logout.setCookie).toEqual([
      'hub_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict',
    ]);
    expect((await send('GET', '/auth/me', { cookie })).status).toBe(401);
    // the signup's own session is a second browser, still signed in
    expect((await send('GET', '/auth/me', { cookie: cookieOf(signup) })).status).toBe(200);
  });

  // Bug caught: an answer that tells an unknown email from a wrong password (status or text), which
  // lets anyone list who has an account.
  test('a wrong password and an unknown email get the same 401', async () => {
    const { email } = await signUp();
    const wrongPassword = await send('POST', '/auth/login', {
      body: { email, password: 'not the password' },
    });
    const unknownEmail = await send('POST', '/auth/login', {
      body: { email: newEmail(), password: PASSWORD },
    });
    for (const answer of [wrongPassword, unknownEmail]) {
      expect(answer.status).toBe(401);
      expect(answer.json).toEqual({ error: 'Email or password is wrong.' });
      expect(answer.setCookie).toEqual([]);
    }
  });

  // Bug caught: the case-sensitive unique index letting `Ann@X` and `ann@x` be two accounts, an
  // email stored with its case or spaces so its owner cannot sign in typing it differently.
  test('an email is one account whatever its case and spacing', async () => {
    const email = newEmail();
    await signUp(` ${email.toUpperCase()} `);
    const again = await send('POST', '/auth/signup', {
      body: { name: 'Bo', email, password: PASSWORD },
    });
    expect(again.status).toBe(409);
    expect(again.json).toEqual({ error: 'That email already has an account.' });
    expect(
      (await send('POST', '/auth/login', { body: { email: `${email} `, password: PASSWORD } }))
        .status,
    ).toBe(200);
  });

  // Bug caught: two sign-ups racing for one email both passing a check-then-insert, or the loser
  // answered 500 instead of 409, or a user left without its account by a half-done transaction.
  test('concurrent sign-ups for one email end in one 201 and the rest 409', async () => {
    const email = newEmail();
    const answers = await Promise.all(
      Array.from({ length: 4 }, async () =>
        send('POST', '/auth/signup', { body: { name: 'Ann', email, password: PASSWORD } }),
      ),
    );
    expect(answers.map((answer) => answer.status).toSorted()).toEqual([201, 409, 409, 409]);
    expect(
      await query(
        `SELECT count(*)::int AS "n" FROM "accounts" JOIN "users" ON "users"."id" = "accounts"."userId"
          WHERE "users"."email" = $1`,
        [email],
      ),
    ).toEqual([{ n: 1 }]);
  });
});

describe('the fields', () => {
  // Bug caught: a field let through at its edge (a blank or 101-character name, a 7-character
  // password, an address that is no email or is over 254 characters), or refused with a message
  // other than the one the sign-in page shows, or two messages for one field.
  const long = (length: number): string =>
    `${'a'.repeat(length - '@test.local'.length)}@test.local`;
  test.each([
    ['signup', { email: newEmail(), password: PASSWORD }, 'name', 'Enter your name.'],
    ['signup', { name: '   ', email: newEmail(), password: PASSWORD }, 'name', 'Enter your name.'],
    [
      'signup',
      { name: 'n'.repeat(101), email: newEmail(), password: PASSWORD },
      'name',
      'Name must be at most 100 characters.',
    ],
    ['signup', { name: 'Ann', email: 'ann', password: PASSWORD }, 'email', 'Enter a valid email.'],
    ['signup', { name: 'Ann', password: PASSWORD }, 'email', 'Enter a valid email.'],
    [
      'signup',
      { name: 'Ann', email: long(255), password: PASSWORD },
      'email',
      'Enter a valid email.',
    ],
    [
      'signup',
      { name: 'Ann', email: newEmail(), password: '1234567' },
      'password',
      'Password must be at least 8 characters.',
    ],
    [
      'signup',
      { name: 'Ann', email: newEmail() },
      'password',
      'Password must be at least 8 characters.',
    ],
    ['login', { email: 'ann', password: PASSWORD }, 'email', 'Enter a valid email.'],
    ['login', { email: newEmail(), password: '' }, 'password', 'Enter your password.'],
  ] as const)('%s with %p: %s says %p', async (route, body, path, message) => {
    const answer = await send('POST', `/auth/${route}`, { body });
    expect(answer.status).toBe(400);
    expect(answer.json).toEqual({ error: 'Invalid input', issues: [{ path, message }] });
  });

  // Bug caught: a field refused at its edge (a 100-character name, a 254-character email or an
  // 8-character password), so a valid sign-up is turned away. High tier (untrusted input).
  test('a 100-character name, a 254-character email and an 8-character password are accepted', async () => {
    const answer = await send('POST', '/auth/signup', {
      body: { name: 'n'.repeat(100), email: long(254), password: '12345678' },
    });
    expect(answer.status).toBe(201);
  });
});

describe('sessions', () => {
  // Bug caught: an expired session still honoured (the lookup ignoring expiresAt) or brought back
  // by a renewal, or expired rows never cleared, so the table grows with every sign-in forever.
  test('an expired session is 401 and not renewed, and the next login deletes it', async () => {
    const { email, cookie, id } = await signUp();
    await query(
      `UPDATE "authSessions" SET "expiresAt" = now() - interval '1 second' WHERE "userId" = $1`,
      [id],
    );
    const refused = await send('GET', '/auth/me', { cookie });
    expect(refused.status).toBe(401);
    expect(refused.setCookie).toEqual([]);
    expect(
      await query(`SELECT "expiresAt" > now() AS "live" FROM "authSessions" WHERE "userId" = $1`, [
        id,
      ]),
    ).toEqual([{ live: false }]);
    await send('POST', '/auth/login', { body: { email, password: PASSWORD } });
    expect(
      await query(`SELECT "expiresAt" > now() AS "live" FROM "authSessions" WHERE "userId" = $1`, [
        id,
      ]),
    ).toEqual([{ live: true }]);
  });

  // Bug caught: a session that ends hard under an open page because use never renews it, a renewal
  // that writes on every request (none due) or never refreshes the cookie (the browser drops it
  // first), or one that passes the 90-day cap counted from sign-in. High tier (authentication).
  test.each([
    ['20 days left renews to 30', 10, 20, 30],
    ['29.5 days left is not due', 1, 29.5, null],
    ['5 days left, signed in 80 days ago, renews only to the cap', 80, 5, 10],
    ['already at the cap is not renewed', 85, 5, null],
  ] as const)('%s', async (_case, signedInDaysAgo, daysLeft, renewedDaysLeft) => {
    const { cookie, id } = await signUp();
    await query(
      `UPDATE "authSessions" SET "createdAt" = now() - $2 * interval '1 day',
              "expiresAt" = now() + $3 * interval '1 day' WHERE "userId" = $1`,
      [id, signedInDaysAgo, daysLeft],
    );
    const answer = await send('GET', '/auth/me', { cookie });
    expect(answer.status).toBe(200);
    const [row] = await query<{ expiresAt: Date }>(
      `SELECT "expiresAt" FROM "authSessions" WHERE "userId" = $1`,
      [id],
    );
    const left = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 1000;
    expect(Math.abs(left - (renewedDaysLeft ?? daysLeft) * DAY)).toBeLessThan(60);
    if (renewedDaysLeft === null) {
      expect(answer.setCookie).toEqual([]);
      return;
    }
    const [line] = answer.setCookie;
    expect(line?.startsWith(`${cookie}; Max-Age=`)).toBe(true);
    const maxAge = Number(/Max-Age=(\d+)/.exec(line ?? '')?.[1]);
    expect(Math.abs(maxAge - renewedDaysLeft * DAY)).toBeLessThan(60);
  });

  // Bug caught: a renewal that fails (the database refusing the write) failing the request of a
  // session that is still valid, instead of answering it and leaving the cookie alone. High tier
  // (authentication). The failure is the database's own: a trigger refuses this user's update.
  test('a renewal the database refuses still answers 200 and sets no cookie', async () => {
    const { cookie, id } = await signUp();
    await query(
      `UPDATE "authSessions" SET "expiresAt" = now() + interval '1 day' WHERE "userId" = $1`,
      [id],
    );
    await sequelize.query(
      `CREATE FUNCTION "refuseRenewal${id}"() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'renewal refused'; END $$;
       CREATE TRIGGER "refuseRenewal${id}" BEFORE UPDATE ON "authSessions"
         FOR EACH ROW WHEN (OLD."userId" = ${id}) EXECUTE FUNCTION "refuseRenewal${id}"();`,
    );
    try {
      const answer = await send('GET', '/auth/me', { cookie });
      expect(answer.status).toBe(200);
      expect(answer.setCookie).toEqual([]);
    } finally {
      await sequelize.query(
        `DROP TRIGGER "refuseRenewal${id}" ON "authSessions"; DROP FUNCTION "refuseRenewal${id}"();`,
      );
    }
  });

  // Bug caught: a session found by something weaker than its exact token (a prefix, a case-folded
  // match, a token made up in the right shape), or a malformed value reaching the query and
  // failing the request with a 500 instead of a 401.
  test.each([
    [
      'one character changed',
      (token: string) => `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`,
    ],
    ['upper-cased', (token: string) => token.toUpperCase()],
    ['made up in the right shape', () => Buffer.alloc(32, 7).toString('base64url')],
    ['empty', () => ''],
  ])('a token %s is 401', async (_case, forge) => {
    const { cookie } = await signUp();
    const forged = `hub_session=${forge(tokenOf(cookie))}`;
    expect(await send('GET', '/auth/me', { cookie: forged })).toEqual({
      status: 401,
      json: { error: 'Not signed in' },
      setCookie: [],
    });
  });

  // Bug caught: the module's default cost lowered (a password stored at less than cost 12), the
  // session token itself stored, so a read of the database is a working sign-in, or a session's
  // lifetime off by a factor of 1000 (a dropped or doubled `* 1000`). It proves what signUp does
  // when given no cost; that the app passes it no cost is the next test's.
  test('signUp with no cost stores a cost-12 hash, a 32-byte token hash and a 30-day expiry', async () => {
    const { signUp: signUpDirect } = await import('../modules/auth/users');
    const { user, token } = await signUpDirect({
      name: 'Ann',
      email: newEmail(),
      password: PASSWORD,
    });
    const [stored] = await query<{ password: string }>(
      `SELECT "password" FROM "users" WHERE "id" = $1`,
      [user.id],
    );
    expect(stored?.password.startsWith('$2b$12$')).toBe(true);
    const [session] = await query<{ tokenHash: Buffer; expiresAt: Date }>(
      `SELECT "tokenHash", "expiresAt" FROM "authSessions" WHERE "userId" = $1`,
      [user.id],
    );
    expect(session?.tokenHash).toHaveLength(32);
    expect(session?.tokenHash.toString('base64url')).not.toBe(token);
    const thirtyDays = Date.now() + 30 * 24 * 60 * 60 * 1000;
    expect(Math.abs((session?.expiresAt.getTime() ?? 0) - thirtyDays)).toBeLessThan(60_000);
  });

  // Bug caught: the app built with no options (as server.ts builds it) hashing below production's
  // cost 12, because a test's lower cost became the app's default. A second app on a port of its
  // own; building it points the hub's push publishers at it, which nothing in this file uses.
  test('an app built with no options hashes passwords at cost 12', async () => {
    const { createApp } = await import('../transport/app');
    const port = await freePort();
    const harnessPort = Bun.env['PORT'];
    Bun.env['PORT'] = String(port);
    const app = await createApp();
    Bun.env['PORT'] = harnessPort;
    await app.listen();
    try {
      const answer = await fetch(`http://127.0.0.1:${port}/api/v1/auth/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: TEST_ORIGIN },
        body: JSON.stringify({ name: 'Ann', email: newEmail(), password: PASSWORD }),
      });
      expect(answer.status).toBe(201);
      const { user } = (await answer.json()) as { user: { id: number } };
      const [stored] = await query<{ password: string }>(
        `SELECT "password" FROM "users" WHERE "id" = $1`,
        [user.id],
      );
      expect(stored?.password.startsWith('$2b$12$')).toBe(true);
    } finally {
      await app.close();
    }
  });
});

describe('the cookie', () => {
  // Bug caught: the cookie readable by scripts, sent cross-site, given a Domain that reaches the
  // editors' hosts, living past its session, or its Secure flag wrong either way: off behind a TLS
  // proxy (the public Host), or on for the plain-http stack on this machine, where Safari drops it.
  test.each([
    ['localhost:3200', false],
    ['127.0.0.1:3200', false],
    ['[::1]:3200', false],
    ['hub.localhost', false],
    ['LOCALHOST', false],
    ['hub.example.com', true],
    ['localhost.example.com', true],
    ['evillocalhost', true],
    ['127.0.0.1.nip.io', true],
  ] as const)('Host %s: Secure %p', async (host, secure) => {
    const { email } = await signUp();
    const login = await send('POST', '/auth/login', { body: { email, password: PASSWORD }, host });
    expect(login.setCookie).toEqual([
      `${cookieOf(login)}; Max-Age=2592000; Path=/; ${secure ? 'Secure; ' : ''}HttpOnly; SameSite=Strict`,
    ]);
    expect(tokenOf(cookieOf(login))).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('the cross-site check', () => {
  // Bug caught: a page on another site able to sign a visitor in or out, or change anything, by
  // posting to the hub; or the check refusing the hub's own page or a client that sends no Origin.
  test('a write from a foreign origin is 403 and changes nothing; the hub page and no Origin pass', async () => {
    const { email, cookie } = await signUp();
    const foreign = { body: { email, password: PASSWORD }, origin: 'https://evil.example' };
    expect(await send('POST', '/auth/login', foreign)).toEqual({
      status: 403,
      json: { error: 'Not allowed from this origin' },
      setCookie: [],
    });
    // an origin that only starts with the hub's is another site
    expect(
      (await send('POST', '/auth/login', { ...foreign, origin: `${TEST_ORIGIN}.evil.example` }))
        .status,
    ).toBe(403);
    expect((await send('POST', '/auth/logout', { cookie, origin: 'null' })).status).toBe(403);
    // the refused logout left the session alive (and a read from a foreign page is no write)
    expect((await send('GET', '/auth/me', { cookie, origin: 'https://evil.example' })).status).toBe(
      200,
    );
    expect(
      (await send('POST', '/auth/login', { body: { email, password: PASSWORD }, origin: null }))
        .status,
    ).toBe(200);
    expect((await send('POST', '/auth/logout', { cookie })).status).toBe(204);
  });
});

describe('what needs a session', () => {
  // Bug caught: a route answered without a session, or a session cookie the hook does not read.
  test('a protected route is 401 with no cookie and answers with one', async () => {
    const { cookie } = await signUp();
    expect(await send('GET', '/sessions')).toEqual({
      status: 401,
      json: { error: 'Not signed in' },
      setCookie: [],
    });
    expect((await send('GET', '/sessions', { cookie })).status).toBe(200);
  });

  // Bug caught: the websocket upgrade not reading the session the hook found (every browser
  // refused), accepting an upgrade with no session, or one from a foreign page that carries the
  // visitor's cookie (cross-site websocket hijacking).
  test.each([
    ['a session from the hub page', 101, true, TEST_ORIGIN],
    ['no session', 401, false, TEST_ORIGIN],
    ['a session from a foreign page', 403, true, 'https://evil.example'],
  ] as const)('an upgrade with %s is %p', async (_case, status, signedIn, origin) => {
    const headers: Record<string, string> = { origin };
    if (signedIn) headers['cookie'] = (await signUp()).cookie;
    expect(await upgradeStatus(`${h.baseUrl.replace('http', 'ws')}/api/v1/ws`, headers)).toBe(
      status,
    );
  });

  // Bug caught: the expiry timer handed a delay past setTimeout's limit (which fires at once and
  // closes every socket as it opens), or a past end read as a wait instead of "over". High tier
  // (authentication).
  test.each([
    ['already past', -5, 0],
    ['now', 0, 0],
    ['a second away', 1000, 1000],
    ['exactly the clamp', 2 ** 31 - 1, 2 ** 31 - 1],
    ['30 days away', 30 * DAY * 1000, 2 ** 31 - 1],
  ] as const)('the next session check for an end %s', (_case, fromNow, wait) => {
    const now = 1_700_000_000_000;
    expect(msUntilCheck(new Date(now + fromNow), now)).toBe(wait);
  });

  // Bug caught: a socket closed at the end its session had when it opened although a request
  // renewed it since, one kept open after its session's row is gone, or one kept open past its end
  // because the database stopped answering (fails open). High tier (authentication).
  const at = 1_700_000_000_000;
  const live = (endsIn: number): { session: SignInSession } => ({
    session: {
      id: 1,
      userId: 1,
      createdAt: new Date(at - DAY * 1000),
      expiresAt: new Date(at + endsIn),
    },
  });
  test.each([
    [
      'a renewed session re-arms for its new end',
      live(30 * DAY * 1000),
      0,
      { kind: 'rearm', expiresAt: new Date(at + 30 * DAY * 1000) },
    ],
    [
      'a session still live re-arms for its end',
      live(5000),
      5000,
      { kind: 'rearm', expiresAt: new Date(at + 5000) },
    ],
    ['a session row gone closes before its known end', { session: null }, 5000, { kind: 'close' }],
    [
      'a failed read past the known end closes',
      { error: new Error('db down') },
      0,
      { kind: 'close' },
    ],
    [
      'a failed read before the known end retries by then',
      { error: new Error('db down') },
      5000,
      { kind: 'retry', wait: 5000 },
    ],
    [
      'a failed read far from the known end retries in a minute',
      { error: new Error('db down') },
      DAY * 1000,
      { kind: 'retry', wait: 60_000 },
    ],
  ] as const)('when the expiry timer fires, %s', (_case, read, knownEndsIn, step) => {
    expect(afterSessionRead(read, new Date(at + knownEndsIn), at)).toEqual(step);
  });

  // Bug caught: a websocket that outlives its session, so a signed-out tab keeps receiving pushes
  // and sending turns on the owner's token; a logout that closes the user's other sessions'
  // sockets too.
  test('logout closes the websockets on that session, and one on another session stays open', async () => {
    const { email, cookie } = await signUp();
    const otherCookie = cookieOf(
      await send('POST', '/auth/login', { body: { email, password: PASSWORD } }),
    );
    const url = `${h.baseUrl.replace('http', 'ws')}/api/v1/ws`;
    const signedOut = openSocket(url, { origin: TEST_ORIGIN, cookie });
    const stays = openSocket(url, { origin: TEST_ORIGIN, cookie: otherCookie });
    const closedWith = new Promise<number>((resolve) => {
      signedOut.socket.addEventListener('close', (event) => {
        resolve(event.code);
      });
    });
    // a pong on each is the server's open handler done, so the logout cannot overtake it
    for (const client of [signedOut, stays]) {
      await client.opened;
      client.send({ type: 'ping' });
      await client.next((message: { type: string }) => message.type === 'pong');
    }

    expect((await send('POST', '/auth/logout', { cookie })).status).toBe(204);
    expect(await closedWith).toBe(1008);
    const pongs = (): number =>
      stays.received.filter((message: { type: string }) => message.type === 'pong').length;
    stays.send({ type: 'ping' });
    await stays.next(() => pongs() === 2);
    expect(stays.socket.readyState).toBe(WebSocket.OPEN);
    await stays.close();
  });
});
