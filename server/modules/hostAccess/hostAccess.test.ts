import { afterEach, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { AgentToolsSchema } from '../../../shared/validation/Agent';
import { serverTools } from '../../../shared/validation/Claude';
import { ServerGrantInputSchema } from '../../../shared/validation/ServerGrant';
import type { GrantFacts, GrantState } from './grantState';
import { grantStateOf } from './grantState';
import { checkHubAdminSetting } from './hubAdminSetting';
import { hubAdminUserId, isHubAdmin } from './hubAdmin';

/*
 * The rules of the server grants that need no database (grantState.ts, ServerGrant.ts, the tool
 * list's refusal of server tools, the hub admin setting): High tier (authorization). The same rules
 * through the database and the REST routes are in server/test/server-grants.test.ts.
 */

describe('whether a grant is active (R6, R7, R8)', () => {
  const now = new Date('2026-11-13T12:00:00.000Z');
  const standing: GrantFacts = {
    revokedAt: null,
    until: 'standing',
    expiresAt: null,
    taskId: null,
    planId: null,
    endedAt: null,
    endedStatus: null,
    taskStatus: null,
    planStatus: null,
  };
  const endedAt = new Date('2026-11-13T10:00:00.000Z');

  // Bug caught: a grant treated as active past its date (the boundary included), after a revoke,
  // after its card or plan closed (reopened since included), or one tied to a card that no longer
  // exists; an active one refused; a reason that does not say when or why it ended.
  test.each<[string, GrantFacts, 'active' | 'revoked' | 'expired' | 'ended', string | null]>([
    ['standing', standing, 'active', null],
    [
      'revoked, standing',
      { ...standing, revokedAt: new Date('2026-11-13T11:00:00.000Z') },
      'revoked',
      'the grant was revoked at 2026-11-13T11:00:00.000Z',
    ],
    [
      'revoked beats an unexpired date',
      {
        ...standing,
        until: 'hours',
        expiresAt: new Date('2026-11-14T00:00:00.000Z'),
        revokedAt: new Date('2026-11-13T11:00:00.000Z'),
      },
      'revoked',
      'the grant was revoked at 2026-11-13T11:00:00.000Z',
    ],
    [
      'hours, one ms left',
      { ...standing, until: 'hours', expiresAt: new Date(now.getTime() + 1) },
      'active',
      null,
    ],
    [
      'hours, exactly now',
      { ...standing, until: 'hours', expiresAt: now },
      'expired',
      'the grant expired at 2026-11-13T12:00:00.000Z',
    ],
    [
      'hours, a day ago',
      { ...standing, until: 'hours', expiresAt: new Date('2026-11-12T12:00:00.000Z') },
      'expired',
      'the grant expired at 2026-11-12T12:00:00.000Z',
    ],
    [
      'hours with no date',
      { ...standing, until: 'hours' },
      'expired',
      'the grant expired at an unknown time',
    ],
    [
      'card in progress',
      { ...standing, until: 'card', taskId: 7, taskStatus: 'inProgress' },
      'active',
      null,
    ],
    [
      'card needsReview',
      { ...standing, until: 'card', taskId: 7, taskStatus: 'needsReview' },
      'active',
      null,
    ],
    [
      'card blocked',
      { ...standing, until: 'card', taskId: 7, taskStatus: 'blocked' },
      'active',
      null,
    ],
    [
      'card done',
      { ...standing, until: 'card', taskId: 7, taskStatus: 'done' },
      'ended',
      'the grant ended: its card #7 is done',
    ],
    [
      'card cancelled',
      { ...standing, until: 'card', taskId: 7, taskStatus: 'cancelled' },
      'ended',
      'the grant ended: its card #7 is cancelled',
    ],
    [
      'card gone',
      { ...standing, until: 'card', taskId: 7 },
      'ended',
      'the grant ended: its card #7 no longer exists',
    ],
    [
      'card done, then reopened',
      {
        ...standing,
        until: 'card',
        taskId: 7,
        taskStatus: 'inProgress',
        endedAt,
        endedStatus: 'done',
      },
      'ended',
      'the grant ended at 2026-11-13T10:00:00.000Z, when its card #7 was done; reopening it does not bring the grant back',
    ],
    [
      'plan cancelled, then requeued',
      {
        ...standing,
        until: 'plan',
        planId: 3,
        planStatus: 'queued',
        endedAt,
        endedStatus: 'cancelled',
      },
      'ended',
      'the grant ended at 2026-11-13T10:00:00.000Z, when its plan #3 was cancelled; reopening it does not bring the grant back',
    ],
    [
      'plan queued',
      { ...standing, until: 'plan', planId: 3, planStatus: 'queued' },
      'active',
      null,
    ],
    [
      'plan done',
      { ...standing, until: 'plan', planId: 3, planStatus: 'done' },
      'ended',
      'the grant ended: its plan #3 is done',
    ],
    [
      'plan cancelled',
      { ...standing, until: 'plan', planId: 3, planStatus: 'cancelled' },
      'ended',
      'the grant ended: its plan #3 is cancelled',
    ],
  ])('%s', (_name, facts, status, reason) => {
    expect(grantStateOf(facts, now)).toEqual({ status, reason } as GrantState);
  });
});

describe('what the user may submit', () => {
  // Bug caught: a grant body with the wrong field for its kind accepted (an hours grant with a
  // card, a card grant with no card), hours at or past the bounds, a level outside the set, a
  // fractional, zero or unsafe (past 2^53 or BIGINT) server, card or plan id, a stray field; the default level not 'observe'.
  test.each<[string, unknown, boolean]>([
    ['standing', { serverId: 1, until: 'standing' }, true],
    ['standing, admin', { serverId: 1, until: 'standing', level: 'admin' }, true],
    ['hours 1', { serverId: 1, until: 'hours', hours: 1 }, true],
    ['hours 720', { serverId: 1, until: 'hours', hours: 720 }, true],
    ['hours 0', { serverId: 1, until: 'hours', hours: 0 }, false],
    ['hours 721', { serverId: 1, until: 'hours', hours: 721 }, false],
    ['hours -1', { serverId: 1, until: 'hours', hours: -1 }, false],
    ['hours 1.5', { serverId: 1, until: 'hours', hours: 1.5 }, false],
    ['hours as text', { serverId: 1, until: 'hours', hours: '2' }, false],
    ['hours null', { serverId: 1, until: 'hours', hours: null }, false],
    ['hours NaN', { serverId: 1, until: 'hours', hours: Number.NaN }, false],
    ['hours infinite', { serverId: 1, until: 'hours', hours: Number.POSITIVE_INFINITY }, false],
    ['hours missing', { serverId: 1, until: 'hours' }, false],
    ['card', { serverId: 1, until: 'card', taskId: 4 }, true],
    ['card with no card', { serverId: 1, until: 'card' }, false],
    ['card with hours', { serverId: 1, until: 'card', taskId: 4, hours: 2 }, false],
    ['plan', { serverId: 1, until: 'plan', planId: 4 }, true],
    ['plan with a card', { serverId: 1, until: 'plan', taskId: 4 }, false],
    ['standing with hours', { serverId: 1, until: 'standing', hours: 2 }, false],
    ['level root', { serverId: 1, until: 'standing', level: 'root' }, false],
    ['server 0', { serverId: 0, until: 'standing' }, false],
    ['server -1', { serverId: -1, until: 'standing' }, false],
    ['server 1.5', { serverId: 1.5, until: 'standing' }, false],
    ['server as text', { serverId: '1', until: 'standing' }, false],
    ['server 2^53 - 1', { serverId: Number.MAX_SAFE_INTEGER, until: 'standing' }, true],
    ['server 2^53', { serverId: 2 ** 53, until: 'standing' }, false],
    ['server past BIGINT', { serverId: 1e19, until: 'standing' }, false],
    ['card 2^53', { serverId: 1, until: 'card', taskId: 2 ** 53 }, false],
    ['card past BIGINT', { serverId: 1, until: 'card', taskId: 1e19 }, false],
    ['card 0', { serverId: 1, until: 'card', taskId: 0 }, false],
    ['plan 2^53', { serverId: 1, until: 'plan', planId: 2 ** 53 }, false],
    ['plan past BIGINT', { serverId: 1, until: 'plan', planId: 1e19 }, false],
    ['plan 0', { serverId: 1, until: 'plan', planId: 0 }, false],
    ['unknown kind', { serverId: 1, until: 'forever' }, false],
  ])('%s is allowed: %p', (_name, body, allowed) => {
    expect(v.safeParse(ServerGrantInputSchema, body).success).toBe(allowed);
  });

  test('the level defaults to observe', () => {
    expect(v.parse(ServerGrantInputSchema, { serverId: 1, until: 'standing' }).level).toBe(
      'observe',
    );
  });
});

describe('server tools in a tool list (R2 to R4)', () => {
  // Bug caught: a server tool name stored in an agent's tool list (the agent save, a write_agent
  // proposal and its approval all parse with this schema), so a name outside the user's grants is
  // attached; the refusal not saying where the tool comes from.
  test.each(serverTools)('%s is refused with where it comes from', (name) => {
    const result = v.safeParse(AgentToolsSchema, ['Read', name]);
    expect(result.success).toBe(false);
    expect(result.issues?.[0]?.message).toBe(
      `${name} cannot be in a tool list: server tools come from the user's per-server grants on the agent's Tools tab, which an agent's request cannot change`,
    );
  });

  test('other tools are still allowed', () => {
    expect(v.parse(AgentToolsSchema, ['Read', 'mcp__hub__view_org'])).toEqual([
      'Read',
      'mcp__hub__view_org',
    ]);
  });
});

describe('the hub admin setting', () => {
  const original = process.env['HUB_ADMIN_USER_ID'];

  afterEach(() => {
    if (original === undefined) delete process.env['HUB_ADMIN_USER_ID'];
    else process.env['HUB_ADMIN_USER_ID'] = original;
  });

  const setAdmin = (value: string | undefined): void => {
    if (value === undefined) delete process.env['HUB_ADMIN_USER_ID'];
    else process.env['HUB_ADMIN_USER_ID'] = value;
  };

  // Bug caught: a malformed id (0, negative, leading zero, fraction, padded, hex, text) read as an
  // admin, most dangerously "0" or "" turning into user 0 or NaN, or an unset setting making
  // someone the admin by default.
  test.each([
    [undefined, null],
    ['', null],
    ['0', null],
    ['-1', null],
    ['01', null],
    ['1.5', null],
    [' 1', null],
    ['1 ', null],
    ['0x1', null],
    ['one', null],
    ['1', 1],
    ['42', 42],
  ])('HUB_ADMIN_USER_ID=%p names %p', (value, admin) => {
    setAdmin(value);
    expect(hubAdminUserId()).toBe(admin);
  });

  // Bug caught: with no admin set, isHubAdmin(0) or isHubAdmin(NaN) true, or another user admin.
  test('only the named user is the admin, and with none set no one is', () => {
    setAdmin('7');
    expect([isHubAdmin(7), isHubAdmin(8), isHubAdmin(0)]).toEqual([true, false, false]);
    setAdmin(undefined);
    expect([isHubAdmin(7), isHubAdmin(0), isHubAdmin(Number.NaN)]).toEqual([false, false, false]);
  });

  // Bug caught: a typo in the setting starting the hub with no admin and no message, or an unset or
  // empty setting (compose passes an empty one) stopping the hub.
  test.each([
    [undefined, true],
    ['', true],
    ['3', true],
    ['abc', false],
    ['0', false],
    ['-2', false],
    ['3.0', false],
  ])('startup with HUB_ADMIN_USER_ID=%p is allowed: %p', (value, allowed) => {
    setAdmin(value);
    if (allowed) expect(() => checkHubAdminSetting()).not.toThrow();
    else expect(() => checkHubAdminSetting()).toThrow(/HUB_ADMIN_USER_ID must be/);
  });
});
