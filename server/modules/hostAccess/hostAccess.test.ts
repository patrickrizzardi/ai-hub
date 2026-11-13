import { afterEach, describe, expect, test } from 'bun:test';
import { hubAdminOnlyTools } from '../../../shared/validation/Claude';
import {
  assertHostToolsAllowed,
  checkHubAdminSetting,
  hostToolRefusalFor,
  hostToolsAdded,
  hostToolsByRequestRefusal,
} from './hostToolGrant';
import { hubAdminUserId, isHubAdmin } from './hubAdmin';

/*
 * Who may have the host access tools (hubAdmin.ts, hostToolGrant.ts): High tier (authorization).
 * The checks read HUB_ADMIN_USER_ID on every call, so each case sets it itself. The calls that
 * enforce these rules through the database are in server/test/host-access-grant.test.ts.
 */

const original = process.env['HUB_ADMIN_USER_ID'];

afterEach(() => {
  if (original === undefined) delete process.env['HUB_ADMIN_USER_ID'];
  else process.env['HUB_ADMIN_USER_ID'] = original;
});

const setAdmin = (value: string | undefined): void => {
  if (value === undefined) delete process.env['HUB_ADMIN_USER_ID'];
  else process.env['HUB_ADMIN_USER_ID'] = value;
};

describe('the hub admin setting', () => {
  // Bug caught: a malformed id (0, negative, leading zero, fraction, padded, hex, text) read as an
  // admin, most dangerously "0" or "" turning into user 0 or NaN, or an unset setting making someone
  // the admin by default.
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

describe('who may have a host tool', () => {
  // Bug caught: a missing setting falling back to "allowed" or to a refusal that does not name the
  // setting; a non-admin refused with the wrong reason.
  test('the admin has none refused; everyone else is refused with a named reason', () => {
    setAdmin('5');
    expect(hostToolRefusalFor(5)).toBeNull();
    expect(hostToolRefusalFor(6)).toBe('host tools can be given only by the hub admin user');
    setAdmin(undefined);
    expect(hostToolRefusalFor(5)).toContain('HUB_ADMIN_USER_ID is not set');
  });

  // Bug caught: a save with a host tool in the list let through for a non-admin, one host tool
  // among many missed, or a list with no host tool refused.
  test.each([
    [5, ['Read'], true],
    [5, ['Read', 'mcp__hub__host_observe'], true],
    [6, ['Read', 'mcp__hub__view_org'], true],
    [6, ['Read', 'mcp__hub__host_observe'], false],
    [6, ['mcp__hub__host_admin_end'], false],
  ])('user %p saving %p is allowed: %p', (userId, tools, allowed) => {
    setAdmin('5');
    if (allowed) expect(() => assertHostToolsAllowed(userId, tools)).not.toThrow();
    else expect(() => assertHostToolsAllowed(userId, tools)).toThrow(/hub admin/);
  });

  test('every host tool is refused for a non-admin, not just the first', () => {
    setAdmin('5');
    for (const name of hubAdminOnlyTools) {
      expect(() => assertHostToolsAllowed(6, [name])).toThrow(name);
    }
  });
});

describe('a request that adds host tools', () => {
  const observe = 'mcp__hub__host_observe';
  const run = 'mcp__hub__host_admin_run';

  // Bug caught: a create or an update adding a host tool let through; an update that keeps a tool
  // the agent already has refused, so an agent could not edit its prompt on the admin's agent;
  // removing one counted as adding.
  test.each([
    ['create with none', null, ['Read'], []],
    ['create with one', null, ['Read', observe], [observe]],
    ['update adding one', ['Read'], ['Read', observe], [observe]],
    ['update keeping one', ['Read', observe], ['Read', observe], []],
    ['update adding a second', [observe], [observe, run], [run]],
    ['update removing one', ['Read', observe], ['Read'], []],
  ])('%s adds %p', (_name, base, proposed, added) => {
    expect(hostToolsAdded(base, proposed)).toEqual(added);
    const refusal = hostToolsByRequestRefusal(base, proposed);
    if (added.length === 0) expect(refusal).toBeNull();
    else expect(refusal).toContain("granted by the hub admin on the agent's Tools tab only");
  });
});
