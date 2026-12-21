import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import type { Sequelize } from 'sequelize';
import { YinzerFlow } from 'yinzerflow';
import type { SignInSession } from '../modules/auth/sessions';
import { afterSessionRead, msUntilCheck } from '../transport/ws/register';
import { freePort, openSocket, startHarness, TEST_ORIGIN, upgradeStatus } from './harness';
import type { Harness } from './harness';

/*
 * Signing up, in and out (transport/http/auth.ts, modules/auth) with the real sign-in hook, the real
 * session cookie and a real database, through the real HTTP layer. High tier (authentication)
 * throughout. Bcrypt runs at cost 4 here (the harness's bcryptCost); the one test of the stored
 * hash calls the module with no cost, which is production's.
 *
 * Past the usual eight tests for one unit: each test below locks a separate contract the sign-in
 * work names (the round trip, the one answer for unknown email and wrong password, case folding,
 * the signup race, the field messages, expiry, renewal and its cap, forged tokens, what is stored,
 * the cookie's attributes, the one cookie name each Host reads, the cross-site check, the websocket
 * and its end, an end that lands while a websocket opens, a protected route, a password change's
 * refusals, its effect on every session, its race, its cost, its refusal of an ended session, a
 * sign-in it overtakes, and the bind values kept out of the error log), and none of them is a branch
 * of another. Run with the compose stack up: see harness.ts.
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

// The session cookie's `<name>=<token>` pair a Set-Cookie carries (`hub_session` on a loopback
// Host, `__Host-hub_session` on any other), ready to send back as a Cookie header.
const cookieOf = (answer: Answer): string => {
  const pair = answer.setCookie
    .find((line) => line.startsWith('hub_session=') || line.startsWith('__Host-hub_session='))
    ?.split(';')[0];
  if (pair === undefined) throw new Error(`no session cookie in ${JSON.stringify(answer)}`);
  return pair;
};

const tokenOf = (cookie: string): string => cookie.slice(cookie.indexOf('=') + 1);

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

// How many other connections to this file's database are waiting on a lock.
const waitingOnALock = async (): Promise<number> => {
  const [row] = await query<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM pg_stat_activity
      WHERE "datname" = current_database() AND "pid" <> pg_backend_pid()
        AND "wait_event_type" = 'Lock'`,
    [],
  );
  return row?.n ?? 0;
};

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
  // cost 12, because a test's lower cost became the app's default; or sign-up open on that app, so
  // anyone who reaches the hub makes an account. A second app on a port of its own; building it
  // points the hub's push publishers at it, which nothing in this file uses.
  test('an app built with no options hashes passwords at cost 12 and refuses sign-up', async () => {
    const { createApp } = await import('../transport/app');
    const { signUp: signUpDirect } = await import('../modules/auth/users');
    const port = await freePort();
    const harnessPort = Bun.env['PORT'];
    Bun.env['PORT'] = String(port);
    const app = await createApp();
    Bun.env['PORT'] = harnessPort;
    await app.listen();
    try {
      const refusedEmail = newEmail();
      const refused = await fetch(`http://127.0.0.1:${port}/api/v1/auth/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: TEST_ORIGIN },
        body: JSON.stringify({ name: 'Ann', email: refusedEmail, password: PASSWORD }),
      });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: 'Sign-up is closed.' });
      expect(refused.headers.getSetCookie()).toEqual([]);
      expect(await query(`SELECT 1 FROM "users" WHERE "email" = $1`, [refusedEmail])).toEqual([]);

      const { user, token } = await signUpDirect(
        { name: 'Ann', email: newEmail(), password: PASSWORD },
        4,
      );
      const changed = await fetch(`http://127.0.0.1:${port}/api/v1/auth/password`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: TEST_ORIGIN,
          cookie: `hub_session=${token}`,
        },
        body: JSON.stringify({ currentPassword: PASSWORD, newPassword: 'a new password' }),
      });
      expect(changed.status).toBe(204);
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
  // editors' hosts, living past its session, its Secure flag wrong either way (off behind a TLS
  // proxy, the public Host; on for the plain-http stack on this machine, where Safari drops it), or
  // its name wrong: plain `hub_session` behind the proxy, where a sibling host can plant one, or
  // `__Host-` on loopback, which a browser refuses over http.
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
  ] as const)('Host %s: Secure and __Host- %p', async (host, secure) => {
    const { email } = await signUp();
    const login = await send('POST', '/auth/login', { body: { email, password: PASSWORD }, host });
    const name = secure ? '__Host-hub_session' : 'hub_session';
    expect(login.setCookie).toEqual([
      `${name}=${tokenOf(cookieOf(login))}; Max-Age=2592000; Path=/; ${secure ? 'Secure; ' : ''}HttpOnly; SameSite=Strict`,
    ]);
    expect(tokenOf(cookieOf(login))).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  // Bug caught: session fixation from an editor page. On the LAN an editor's host shares the hub's
  // registrable domain and can plant `hub_session; Domain=<that domain>`, which the browser sends
  // to the hub: read there, it signs the victim's browser in as the planter. So behind the proxy
  // only `__Host-hub_session` counts, on loopback only `hub_session` does, and logout behind the
  // proxy expires the `__Host-` name (with Secure, or the browser ignores it). High tier
  // (authentication).
  test.each([
    ['hub.example.com', '__Host-hub_session', 'hub_session'],
    ['localhost:3200', 'hub_session', '__Host-hub_session'],
  ] as const)('Host %s reads only %s', async (host, read, ignored) => {
    const { email } = await signUp();
    const login = await send('POST', '/auth/login', { body: { email, password: PASSWORD }, host });
    const token = tokenOf(cookieOf(login));
    expect((await send('GET', '/auth/me', { cookie: `${ignored}=${token}`, host })).status).toBe(
      401,
    );
    expect(
      (await send('GET', '/auth/me', { cookie: `${ignored}=${token}; ${read}=${token}`, host }))
        .status,
    ).toBe(200);
    const logout = await send('POST', '/auth/logout', { cookie: `${read}=${token}`, host });
    expect(logout.status).toBe(204);
    expect(logout.setCookie).toEqual([
      `${read}=; Max-Age=0; Path=/; ${read.startsWith('__Host-') ? 'Secure; ' : ''}HttpOnly; SameSite=Strict`,
    ]);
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
    expect((await send('GET', '/sessions?topLevel=true', { cookie })).status).toBe(200);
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

  // Bug caught: a websocket whose upgrade read its session just before a sign-out (or a password
  // change) committed, and that opened just after the route's closeSessionSockets ran, living on
  // the deleted session until its expiry timer, up to about 25 days. High tier (authentication).
  // This app's one hook signs the upgrade in as requireUser does and then ends that session, row
  // and sockets, as the logout route does, so the end lands between the upgrade's read and `open`.
  test('a websocket whose session ends while its upgrade is under way is closed 1008 when it opens', async () => {
    const { closeSessionSockets, registerWsRoute } = await import('../transport/ws/register');
    const { deleteSession, findSession } = await import('../modules/auth/sessions');
    const { cookie } = await signUp();
    const port = await freePort();
    const app = new YinzerFlow({
      port,
      host: '127.0.0.1',
      websocket: { allowedOrigins: [TEST_ORIGIN] },
    });
    app.beforeAll([
      async (ctx) => {
        const session = await findSession(tokenOf(cookie));
        if (session !== null) {
          ctx.state['userId'] = session.userId;
          ctx.state['session'] = session;
          await deleteSession(session.id);
          closeSessionSockets(session.id);
        }
        return undefined;
      },
    ]);
    registerWsRoute(app, { path: '/probe', allowedOrigins: [TEST_ORIGIN], handlers: {} });
    await app.listen();
    try {
      const client = openSocket(`ws://127.0.0.1:${port}/probe`, { origin: TEST_ORIGIN, cookie });
      const closedWith = await new Promise<number>((resolve) => {
        client.socket.addEventListener('close', (event) => {
          resolve(event.code);
        });
      });
      expect(closedWith).toBe(1008);
    } finally {
      await app.close();
    }
  });
});

describe('changing a password', () => {
  const NEW_PASSWORD = 'staple battery horse';

  const loginStatus = async (email: string, password: string): Promise<number> =>
    (await send('POST', '/auth/login', { body: { email, password } })).status;

  // Bug caught: a password changed without the right current one (anyone at an unlocked browser
  // takes the account), a refusal that changes it anyway or signs the other browsers out, a short
  // new password let through, a refusal not under its field (the form cannot show it), a wrong
  // current answered 401 (the client reads that as a lost session), or the route open with no
  // session. High tier (authentication).
  test.each([
    [
      'a wrong current password',
      { currentPassword: 'not the password', newPassword: NEW_PASSWORD },
      400,
      {
        error: 'Invalid input',
        issues: [{ path: 'currentPassword', message: 'Current password is wrong.' }],
      },
    ],
    [
      'a 7-character new password',
      { currentPassword: PASSWORD, newPassword: '1234567' },
      400,
      {
        error: 'Invalid input',
        issues: [{ path: 'newPassword', message: 'Password must be at least 8 characters.' }],
      },
    ],
    [
      'no current password',
      { newPassword: NEW_PASSWORD },
      400,
      {
        error: 'Invalid input',
        issues: [{ path: 'currentPassword', message: 'Enter your current password.' }],
      },
    ],
    [
      'no new password',
      { currentPassword: PASSWORD },
      400,
      {
        error: 'Invalid input',
        issues: [{ path: 'newPassword', message: 'Password must be at least 8 characters.' }],
      },
    ],
    [
      'an empty body',
      {},
      400,
      {
        error: 'Invalid input',
        issues: [
          { path: 'currentPassword', message: 'Enter your current password.' },
          { path: 'newPassword', message: 'Password must be at least 8 characters.' },
        ],
      },
    ],
    [
      'no session',
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      401,
      { error: 'Not signed in' },
    ],
  ] as const)('%s is refused and changes nothing', async (_case, body, status, json) => {
    const { email, cookie } = await signUp();
    const other = cookieOf(
      await send('POST', '/auth/login', { body: { email, password: PASSWORD } }),
    );
    const answer = await send('POST', '/auth/password', {
      body,
      ...(status === 401 ? {} : { cookie }),
    });
    expect(answer).toEqual({ status, json, setCookie: [] });
    expect(await loginStatus(email, PASSWORD)).toBe(200);
    expect((await send('GET', '/auth/me', { cookie: other })).status).toBe(200);
    // a refusal never signs the caller out of its own browser
    expect((await send('GET', '/auth/me', { cookie })).status).toBe(200);
  });

  // Bug caught: the old password still signing in after a change, the new one not, the caller
  // signed out of its own browser (its cookie cleared or its session deleted), another browser of
  // the same user left signed in, its websocket left open or its editor sign-in still honoured
  // (the route not calling endHubSession, so the editor's cached read keeps it for seconds), or
  // another user's sessions ended too. High tier (authentication).
  test('a change signs in with the new password only, ends the other sessions, their sockets and editors, and keeps this one', async () => {
    const { email, cookie, id } = await signUp();
    const otherCookie = cookieOf(
      await send('POST', '/auth/login', { body: { email, password: PASSWORD } }),
    );
    const stranger = await signUp();
    const { findSession } = await import('../modules/auth/sessions');
    const { editorSignIn } = await import('../modules/editor/signIn');
    const otherSession = await findSession(tokenOf(otherCookie));
    const editors = editorSignIn();
    const launchId = `launch-${id}`;
    const caller = await editors.redeem(
      editors.mint({ userId: id, launchId, hubSessionId: otherSession?.id ?? 0 }),
      launchId,
    );
    const editorToken = caller === null ? null : editors.startSession(caller);
    expect(await editors.authenticate(editorToken, launchId)).not.toBeNull();
    const url = `${h.baseUrl.replace('http', 'ws')}/api/v1/ws`;
    const revoked = openSocket(url, { origin: TEST_ORIGIN, cookie: otherCookie });
    const own = openSocket(url, { origin: TEST_ORIGIN, cookie });
    const closedWith = new Promise<number>((resolve) => {
      revoked.socket.addEventListener('close', (event) => {
        resolve(event.code);
      });
    });
    // a pong on each is the server's open handler done, so the change cannot overtake it
    for (const client of [revoked, own]) {
      await client.opened;
      client.send({ type: 'ping' });
      await client.next((message: { type: string }) => message.type === 'pong');
    }

    const answer = await send('POST', '/auth/password', {
      body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      cookie,
    });
    expect(answer).toEqual({ status: 204, json: undefined, setCookie: [] });
    expect(await closedWith).toBe(1008);
    expect(await editors.authenticate(editorToken, launchId)).toBeNull();
    expect((await send('GET', '/auth/me', { cookie: otherCookie })).status).toBe(401);
    expect((await send('GET', '/auth/me', { cookie })).status).toBe(200);
    expect((await send('GET', '/auth/me', { cookie: stranger.cookie })).status).toBe(200);
    own.send({ type: 'ping' });
    await own.next(
      () =>
        own.received.filter((message: { type: string }) => message.type === 'pong').length === 2,
    );
    expect(own.socket.readyState).toBe(WebSocket.OPEN);
    await own.close();
    expect(await loginStatus(email, PASSWORD)).toBe(401);
    expect(await loginStatus(email, NEW_PASSWORD)).toBe(200);
  });

  // Bug caught: two changes from two browsers of one user racing, both checked against the old
  // password, each deleting the other's session (the user signed out everywhere), the stored hash
  // being the one whose answer was a refusal, or the loser answered anything but signed out (a 500,
  // or "Current password is wrong." to a browser whose session the winner ended). High tier (data
  // integrity).
  test('two changes racing from two browsers: one succeeds and its password and session stand', async () => {
    const { email, cookie } = await signUp();
    const otherCookie = cookieOf(
      await send('POST', '/auth/login', { body: { email, password: PASSWORD } }),
    );
    const [first, second] = await Promise.all(
      [
        [cookie, 'first new password'],
        [otherCookie, 'second new password'],
      ].map(async ([from, newPassword]) =>
        send('POST', '/auth/password', {
          body: { currentPassword: PASSWORD, newPassword },
          ...(from === undefined ? {} : { cookie: from }),
        }),
      ),
    );
    const statuses = [first?.status, second?.status];
    expect(statuses.filter((status) => status === 204)).toHaveLength(1);
    const winner = first?.status === 204 ? 0 : 1;
    expect(winner === 0 ? second : first).toEqual({
      status: 401,
      json: { error: 'Not signed in' },
      setCookie: [],
    });
    const winnerCookie = winner === 0 ? cookie : otherCookie;
    expect((await send('GET', '/auth/me', { cookie: winnerCookie })).status).toBe(200);
    expect(
      await loginStatus(email, winner === 0 ? 'first new password' : 'second new password'),
    ).toBe(200);
    expect(
      await loginStatus(email, winner === 0 ? 'second new password' : 'first new password'),
    ).toBe(401);
  });

  // Bug caught: the change storing the new password below production's cost 12 when given no cost.
  test('changePassword with no cost stores a cost-12 hash', async () => {
    const { changePassword } = await import('../modules/auth/users');
    const { id } = await signUp();
    const [session] = await query<{ id: number }>(
      `SELECT "id" FROM "authSessions" WHERE "userId" = $1`,
      [id],
    );
    await changePassword(id, session?.id ?? 0, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    const [stored] = await query<{ password: string }>(
      `SELECT "password" FROM "users" WHERE "id" = $1`,
      [id],
    );
    expect(stored?.password.startsWith('$2b$12$')).toBe(true);
  });

  // Bug caught: a caller whose session has already ended (signed out elsewhere, or ended by another
  // browser's change) told "Current password is wrong." instead of signed out, or the change going
  // through on an ended session. High tier (authentication). Through the module: the route's
  // sign-in hook would refuse an ended session before the change ever ran.
  test('a change from a session that has ended is refused as signed out, whatever the password, and changes nothing', async () => {
    const { changePassword } = await import('../modules/auth/users');
    const { findSession } = await import('../modules/auth/sessions');
    const { toErrorResponse } = await import('../transport/errors');
    const { email, cookie, id } = await signUp();
    const ended = await findSession(tokenOf(cookie));
    expect((await send('POST', '/auth/logout', { cookie })).status).toBe(204);
    for (const currentPassword of [PASSWORD, 'not the password']) {
      const refused: unknown = await changePassword(
        id,
        ended?.id ?? 0,
        { currentPassword, newPassword: NEW_PASSWORD },
        4,
      ).catch((error: unknown) => error);
      expect(toErrorResponse(refused)).toEqual({ status: 401, body: { error: 'Not signed in' } });
    }
    expect(await loginStatus(email, PASSWORD)).toBe(200);
  });

  // Bug caught: a sign-in with the old password that a change overtakes (checked before the change
  // commits, its session made after) leaving a session the change never ended, so whoever knew the
  // old password keeps the account. High tier (authentication). The change is held open by hand:
  // its transaction holds the user's row, has written the new hash and ended the sessions, and
  // commits only once the sign-in is seen waiting on the row, so the order is fixed, not timed.
  test('a sign-in checked against the old password while a change commits makes no session', async () => {
    const { logIn } = await import('../modules/auth/users');
    const { email, id } = await signUp();
    const newHash = await Bun.password.hash(NEW_PASSWORD, { algorithm: 'bcrypt', cost: 4 });
    let signIn: Promise<unknown> = Promise.resolve();
    await sequelize.transaction(async (transaction) => {
      await sequelize.query(`SELECT 1 FROM "users" WHERE "id" = $1 FOR UPDATE`, {
        bind: [id],
        transaction,
      });
      await sequelize.query(`UPDATE "users" SET "password" = $2 WHERE "id" = $1`, {
        bind: [id, newHash],
        transaction,
      });
      await sequelize.query(`DELETE FROM "authSessions" WHERE "userId" = $1`, {
        bind: [id],
        transaction,
      });
      signIn = logIn({ email, password: PASSWORD }, 4).then(
        () => 'signed in',
        (error: unknown) => error,
      );
      // the sign-in has read the old hash (the change is not committed) and now waits on the row
      while ((await waitingOnALock()) === 0) await Bun.sleep(2);
    });
    const { toErrorResponse } = await import('../transport/errors');
    expect(toErrorResponse(await signIn)).toEqual({
      status: 401,
      body: { error: 'Email or password is wrong.' },
    });
    expect(
      await query(`SELECT count(*)::int AS "n" FROM "authSessions" WHERE "userId" = $1`, [id]),
    ).toEqual([{ n: 0 }]);
  });
});

describe('the error log', () => {
  // Bug caught: a failed query's bind values (a new password's hash, a secret) written to the
  // error log with the error, which prints every property Sequelize put on it. High tier (secrets).
  test('a failed query logged through the transport logger prints its SQL but not its bind values', async () => {
    const { log } = await import('../transport/log');
    const secret = `$2b$12$${crypto.randomUUID()}`;
    const failed: unknown = await sequelize
      .query(`SELECT $1::text FROM "noSuchTable"`, { bind: [secret], type: QueryTypes.SELECT })
      .catch((error: unknown) => error);
    const printed: Array<string> = [];
    const spy = spyOn(console, 'error').mockImplementation((...args: Array<unknown>) => {
      printed.push(args.map((arg) => Bun.inspect(arg)).join(' '));
    });
    try {
      log.error('POST /auth/password failed', failed);
    } finally {
      spy.mockRestore();
    }
    expect(printed.join('\n')).toContain('noSuchTable');
    expect(printed.join('\n')).not.toContain(secret);
  });
});
