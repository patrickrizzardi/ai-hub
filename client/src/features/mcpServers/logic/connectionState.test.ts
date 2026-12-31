import { expect, test } from 'bun:test';

import {
  authBadgeOf,
  connectionOf,
  failureWords,
  WAIT_RAN_OUT,
  whenWords,
} from './connectionState';
import type { McpServerView } from '@shared/validation/McpServer';

const NOW = Date.parse('2026-12-02T15:00:00.000Z');

const server = (over: Partial<McpServerView> = {}): McpServerView => ({
  id: 1,
  name: 'linear',
  url: 'https://mcp.linear.app/mcp',
  ssh: null,
  database: null,
  hasKey: false,
  auth: 'none',
  oauthClientId: null,
  oauthSettings: null,
  oauthConnectResult: null,
  oauthClientSecretHeld: false,
  oauthExpiresAt: null,
  oauthRenewable: false,
  testedAt: null,
  testResult: null,
  agentIds: [],
  ...over,
});

const failedResult = {
  at: '2026-12-02T14:50:00.000Z',
  ok: false,
  reason: 'token_refused' as const,
  detail: 'invalid_scope',
};
const okResult = { at: '2026-12-02T14:42:00.000Z', ok: true, reason: null, detail: null };
const idle = { disconnect: false, waitEnded: null, landedFailure: false, now: NOW } as const;

test("High: a dialog opened by a failed callback shows the failure over a working sign-in (bug: a failed callback lands on a connected server's dialog, which says Connected and hides it)", () => {
  const working = server({ auth: 'oauth', oauthConnectResult: failedResult });
  expect(connectionOf({ ...idle, server: working, attempt: null }).kind).toBe('connected');
  expect(connectionOf({ ...idle, server: working, attempt: null, landedFailure: true })).toEqual({
    kind: 'failed',
    reason: 'token_refused',
    detail: 'invalid_scope',
  });
  const reconnected = server({ auth: 'oauth', oauthConnectResult: okResult });
  expect(
    connectionOf({ ...idle, server: reconnected, attempt: null, landedFailure: true }).kind,
  ).toBe('connected');
});

test('High: a Connect this dialog started waits until the server holds a newer result (bug: the row says Connected for an unfinished Connect, or Waiting after the hub pushed its result)', () => {
  const attempt = { resultAtStart: okResult.at, startedAt: NOW };
  const held = server({ auth: 'oauth', oauthConnectResult: okResult });
  expect(connectionOf({ ...idle, server: held, attempt }).kind).toBe('connecting');
  const finished = server({
    auth: 'oauth',
    oauthConnectResult: { ...okResult, at: '2026-12-02T14:59:00.000Z' },
  });
  expect(connectionOf({ ...idle, server: finished, attempt }).kind).toBe('connected');
  const refused = server({ auth: 'oauth', oauthConnectResult: failedResult });
  expect(connectionOf({ ...idle, server: refused, attempt })).toEqual({
    kind: 'failed',
    reason: 'token_refused',
    detail: 'invalid_scope',
  });
});

test('High: the wait ends as Failed on timeout and as the held state when stopped (bug: a wait that ran out, or that the owner stopped, shows Waiting for ever)', () => {
  const attempt = { resultAtStart: null, startedAt: NOW };
  expect(connectionOf({ ...idle, server: server(), attempt, waitEnded: 'timeout' })).toEqual({
    kind: 'failed',
    reason: null,
    detail: WAIT_RAN_OUT,
  });
  expect(connectionOf({ ...idle, server: server(), attempt, waitEnded: 'stopped' }).kind).toBe(
    'notConnected',
  );
});

test('High: an old failure shows only without a sign-in; this dialog’s own failure shows over one (bug: an old failure hides a working sign-in, or a new one is hidden by it)', () => {
  const working = server({ auth: 'oauth', oauthConnectResult: failedResult });
  expect(connectionOf({ ...idle, server: working, attempt: null }).kind).toBe('connected');
  expect(
    connectionOf({ ...idle, server: server({ oauthConnectResult: failedResult }), attempt: null })
      .kind,
  ).toBe('failed');
  const attempt = { resultAtStart: okResult.at, startedAt: NOW };
  expect(connectionOf({ ...idle, server: working, attempt }).kind).toBe('failed');
});

test('High: expired needs a past expiry and no renewal (bug: an access token that cannot be renewed reads Connected; one that can be renewed reads Expired)', () => {
  const past = '2026-11-30T09:12:00.000Z';
  const held = { auth: 'oauth' as const, oauthConnectResult: okResult };
  expect(
    connectionOf({
      ...idle,
      server: server({ ...held, oauthExpiresAt: past, oauthRenewable: false }),
      attempt: null,
    }),
  ).toEqual({ kind: 'expired', expiredAt: past });
  expect(
    connectionOf({
      ...idle,
      server: server({ ...held, oauthExpiresAt: past, oauthRenewable: true }),
      attempt: null,
    }).kind,
  ).toBe('connected');
  expect(
    connectionOf({ ...idle, server: server({ ...held, oauthExpiresAt: null }), attempt: null })
      .kind,
  ).toBe('connected');
  expect(
    connectionOf({ ...idle, server: server({ ...held }), attempt: null, disconnect: true }).kind,
  ).toBe('disconnecting');
});

test('High: the card badge names the connection (bug: the card badge says "OAuth connected" for an expired or never-connected server)', () => {
  const held = { auth: 'oauth' as const };
  expect(authBadgeOf(server({ ...held }), NOW)).toEqual({ tone: 'ok', label: 'OAuth connected' });
  expect(
    authBadgeOf(server({ ...held, oauthExpiresAt: '2026-11-30T09:12:00.000Z' }), NOW).label,
  ).toBe('OAuth expired');
  expect(authBadgeOf(server({ oauthConnectResult: failedResult }), NOW)).toEqual({
    tone: 'crit',
    label: 'OAuth failed',
  });
  expect(
    authBadgeOf(
      server({
        oauthSettings: {
          scope: null,
          extraParams: {},
          authorizeUrl: null,
          tokenUrl: null,
          registrationUrl: null,
          tokenPath: null,
        },
      }),
      NOW,
    ).label,
  ).toBe('OAuth not connected');
  expect(authBadgeOf(server({ auth: 'key' }), NOW).label).toBe('key set');
  expect(authBadgeOf(server(), NOW).label).toBe('no key');
});

test('failure words quote the provider, else use the hub’s wording of the reason', () => {
  expect(failureWords('token_refused', 'invalid_scope', 'mcp.linear.app')).toEqual({
    lead: 'The sign-in failed. mcp.linear.app said:',
    quote: 'invalid_scope',
  });
  expect(failureWords('state_invalid', null, 'x').quote).toBeNull();
  expect(failureWords('state_invalid', null, 'x').lead).toContain('expired');
});

test('times read as clock times, with the day only when it is not today', () => {
  const sameDay = new Date(NOW + 60_000).toISOString();
  expect(whenWords(sameDay, NOW)).toMatch(/^\d\d:\d\d today$/);
  expect(whenWords('2026-11-30T09:12:00.000Z', NOW)).toMatch(/^30 Nov at \d\d:\d\d$/);
});
