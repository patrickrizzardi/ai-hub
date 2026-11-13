import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  HOST_ADMIN_RUN,
  HOST_TOOLS,
  secondsFromNow,
  startHostWorld,
  VALID_HOST_INPUT,
} from './hostAccessWorld';
import type { HostRun, HostWorld, Owner } from './hostAccessWorld';
import type { Harness } from './harness';

/*
 * R6–R10 and R12, from the admin session contract (card #340) and the admin tools contract (card
 * #341): host_admin_run runs only inside an open admin session that belongs to the calling hub
 * session, and the session's REST is the hub admin's alone.
 *
 * All High tier (authorization, and a session state machine). Rows are seeded in the database
 * around the app (hostAdminSessions), so a refusal is read against exactly the state under test.
 * A refusal here means: the call is refused, no audit row is written (nothing ran), and the session
 * row is as the contract leaves it. Every test ends with the granted twin, the same call in a
 * state that allows it, which must write its audit row (the transport is a closed port, so the
 * row is `failed`; only that it exists is read): a code that refuses every admin call passes the
 * refusals and fails the twin.
 */

let world: HostWorld;
let hub: Harness;

beforeAll(async () => {
  world = await startHostWorld();
  hub = world.hub;
});

afterAll(async () => {
  await world.stop();
});

beforeEach(async () => {
  world.resetHostEnv();
  await world.clearHostRows();
});

const RUN_INPUT = VALID_HOST_INPUT[HOST_ADMIN_RUN] ?? {};
const SESSIONS_PATH = '/api/v1/host/admin-sessions';

interface AdminWorld {
  owner: Owner;
  agentId: number;
  first: HostRun;
  second: HostRun;
}

// The hub admin, an agent holding every host tool, and two sessions of that agent.
const adminWorld = async (): Promise<AdminWorld> => {
  const owner = await world.newOwner(true);
  const agentId = await world.newHostAgent(owner, 'Operator', ['Read', ...HOST_TOOLS]);
  const [first, second] = [
    await world.startSession(owner, agentId),
    await world.startSession(owner, agentId),
  ];
  return { owner, agentId, first, second };
};

const open = (admin: AdminWorld, run: HostRun, expiresAt = secondsFromNow(1800)) =>
  world.seedAdminSession({
    userId: admin.owner.user,
    sessionId: run.sessionId,
    status: 'open',
    expiresAt,
  });

// The run's host_admin_run call, refused with nothing run; the audit table stays as it was.
const expectRefusedRun = async (admin: AdminWorld, run: HostRun): Promise<string> => {
  const outcome = await world.call(run, HOST_ADMIN_RUN, RUN_INPUT);
  expect([outcome.present, outcome.refused]).toEqual([true, true]);
  expect(await world.commands(admin.owner.user)).toEqual([]);
  return outcome.text;
};

// The granted twin: an open, unexpired session of the run, and the call writes its audit row.
const expectAllowedRun = async (admin: AdminWorld, run: HostRun): Promise<void> => {
  await world.clearHostRows();
  const openId = await open(admin, run);
  await world.call(run, HOST_ADMIN_RUN, RUN_INPUT);
  const rows = await world.commands(admin.owner.user);
  expect(rows).toHaveLength(1);
  expect([rows[0]?.level, rows[0]?.adminSessionId]).toEqual(['admin', openId]);
};

describe('R6: an admin command with no open session', () => {
  // High tier (authorization). Bug caught, one row per state: a command that runs because the
  // agent holds the tool (the grant checked, the session not); an ended session of this very
  // session still counted as open; a refusal that opens a session or writes a row.
  test.each([
    ['no session row at all', false],
    ['only an ended session of this session', true],
  ])('%s: refused, nothing runs', async (_state, hasEnded) => {
    const admin = await adminWorld();
    if (hasEnded) {
      await world.seedAdminSession({
        userId: admin.owner.user,
        sessionId: admin.first.sessionId,
        status: 'ended',
        expiresAt: secondsFromNow(1800),
      });
    }
    const before = await world.adminSessions(admin.owner.user);

    await expectRefusedRun(admin, admin.first);
    expect(await world.adminSessions(admin.owner.user)).toEqual(before);

    await expectAllowedRun(admin, admin.first);
  });
});

describe('R7: an admin command after expiresAt, the timer suppressed', () => {
  // High tier (authorization, time). Bug caught: expiry enforced by the timer alone, so a session
  // whose timer did not fire (a restart, a stalled loop) still runs commands; the refusal not
  // naming the expiry time; the session left open after the refusal; the expired call writing a
  // row. The expiry is written into the database as the contract says, so no timer is involved.
  test('the call is refused naming the expiry, and the session ends as expired', async () => {
    const admin = await adminWorld();
    const expiresAt = secondsFromNow(-60);
    const openId = await open(admin, admin.first, expiresAt);

    const text = await expectRefusedRun(admin, admin.first);
    expect(text).toContain(expiresAt.toISOString());

    const ended = await world.adminSession(openId);
    expect([ended?.status, ended?.endReason]).toEqual(['ended', 'expired']);
    expect(ended?.endedAt).not.toBeNull();
    // a second call is refused too: the session is over, not just late
    await expectRefusedRun(admin, admin.first);

    await expectAllowedRun(admin, admin.first);
  });
});

describe('R8: an admin command while awaiting login', () => {
  // High tier (authorization, state machine). Bug caught: a command run on a session whose login
  // is not finished (the row exists, so "a session exists" passes); a refusal that ends the
  // pending login, so the owner's login can no longer complete.
  test('is refused, nothing runs, and the login is left pending', async () => {
    const admin = await adminWorld();
    const pendingId = await world.seedAdminSession({
      userId: admin.owner.user,
      sessionId: admin.first.sessionId,
      status: 'awaitingLogin',
    });

    await expectRefusedRun(admin, admin.first);
    const after = await world.adminSession(pendingId);
    expect([after?.status, after?.endedAt, after?.endReason]).toEqual([
      'awaitingLogin',
      null,
      null,
    ]);

    await expectAllowedRun(admin, admin.first);
  });
});

describe('R9: an admin command from a different hub session than the one opened for', () => {
  // High tier (authorization). Bug caught: the open session looked up by user or agent instead of
  // by hub session, so a second session of the same agent (or a dispatched child) uses the first
  // one's login; a refusal that ends or moves the first session's row.
  test('is refused, nothing runs, and the first session keeps its open session', async () => {
    const admin = await adminWorld();
    const openId = await open(admin, admin.first);

    await expectRefusedRun(admin, admin.second);
    const after = await world.adminSession(openId);
    expect([after?.status, after?.sessionId, after?.endReason]).toEqual([
      'open',
      admin.first.sessionId,
      null,
    ]);

    // the session it was opened for runs
    const owned = await world.call(admin.first, HOST_ADMIN_RUN, RUN_INPUT);
    expect(owned.present).toBe(true);
    const rows = await world.commands(admin.owner.user);
    expect(rows).toHaveLength(1);
    expect([rows[0]?.sessionId, rows[0]?.adminSessionId]).toEqual([admin.first.sessionId, openId]);
  });
});

describe('R10: the admin session REST is the hub admin only', () => {
  // High tier (authorization). Bug caught, one endpoint each: open, end, read-current and the audit
  // list answering a user who is not the hub admin (a 404 or an empty answer instead of 403, or
  // data); an open that creates a row, or an end that ends the admin's session, before the answer.
  test('a user who is not the hub admin gets 403 on every route, and nothing changes', async () => {
    const admin = await adminWorld();
    const stranger = await world.newOwner(false);
    const strangerAgent = await world.newHostAgent(stranger, 'Stranger', ['Read', ...HOST_TOOLS]);
    const strangerRun = await world.startSession(stranger, strangerAgent);
    const openId = await open(admin, admin.first);
    const before = await world.adminSessions(admin.owner.user);

    const attempts = [
      await hub.api(stranger.user, 'POST', SESSIONS_PATH, {
        sessionId: strangerRun.sessionId,
      }),
      await hub.api(stranger.user, 'POST', `${SESSIONS_PATH}/${openId}/end`),
      await hub.api(stranger.user, 'GET', `${SESSIONS_PATH}/current`),
      await hub.api(stranger.user, 'GET', '/api/v1/host/commands'),
    ];
    expect(attempts.map((attempt) => attempt.status)).toEqual([403, 403, 403, 403]);
    expect(await world.adminSessions(admin.owner.user)).toEqual(before);
    expect(await world.adminSessions(stranger.user)).toEqual([]);

    // the hub admin is not refused by the same routes
    expect((await hub.api(admin.owner.user, 'GET', `${SESSIONS_PATH}/current`)).status).toBe(200);
    expect((await hub.api(admin.owner.user, 'GET', '/api/v1/host/commands')).status).toBe(200);
    const ended = await hub.api(admin.owner.user, 'POST', `${SESSIONS_PATH}/${openId}/end`);
    expect(ended.status).not.toBe(403);
    await world.clearHostRows();
    const opened = await hub.api(admin.owner.user, 'POST', SESSIONS_PATH, {
      sessionId: admin.first.sessionId,
    });
    expect(opened.status).not.toBe(403);
  });
});

describe('R12: an admin open on a transport with no login step, outside dev/test', () => {
  // High tier (authorization). Bug caught: plain SSH, which has no login step, opening an admin
  // session outside dev/test (HOST_ADMIN_ALLOW_NO_LOGIN unset) with no one having logged in, so
  // anything that can reach the REST holds admin; the refusal leaving an awaiting or open row; the
  // opt-in env var not opening it (the test compose sets it). Runs against the compose sshd.
  test('is refused and leaves no session, and opens with HOST_ADMIN_ALLOW_NO_LOGIN=1', async () => {
    const admin = await adminWorld();
    world.useComposeSshd();
    expect(
      Bun.env['HOST_SSH_HOST'],
      'the compose sshd is not in the test environment',
    ).toBeDefined();
    world.setEnv('HOST_ADMIN_ALLOW_NO_LOGIN', undefined);

    const refused = await hub.api(admin.owner.user, 'POST', SESSIONS_PATH, {
      sessionId: admin.first.sessionId,
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    expect(await world.adminSessions(admin.owner.user)).toEqual([]);

    world.setEnv('HOST_ADMIN_ALLOW_NO_LOGIN', '1');
    const opened = await hub.api(admin.owner.user, 'POST', SESSIONS_PATH, {
      sessionId: admin.first.sessionId,
    });
    expect(opened.status).toBeLessThan(300);
    const [row] = await world.adminSessions(admin.owner.user);
    expect([row?.status, row?.sessionId]).toEqual(['open', admin.first.sessionId]);
  });
});
