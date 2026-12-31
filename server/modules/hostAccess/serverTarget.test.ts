import { describe, expect, test } from 'bun:test';
import { checkTarget } from './serverTarget';
import type { ServerTarget } from './transport';

/*
 * Untrusted input: a user filled these fields in, and they reach ssh's argv and a
 * KnownHostsCommand's environment.
 */

const GOOD: ServerTarget = {
  userId: 1,
  serverId: 2,
  address: '203.0.113.7',
  hostKeyAlias: 'my-server',
  port: 22,
  sshUser: 'deploy',
  hostKey:
    'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL4LT2RbGSWfaf63UmhHCPUcDnIhmEybf3DYJ5SjJ17p comment',
  adapter: 'direct',
};

describe('checkTarget', () => {
  test('High: a good target gives the pinned key, comment dropped', () => {
    expect(checkTarget(GOOD)).toEqual({
      ok: true,
      value: {
        type: 'ssh-ed25519',
        base64: 'AAAAC3NzaC1lZDI1NTE5AAAAIL4LT2RbGSWfaf63UmhHCPUcDnIhmEybf3DYJ5SjJ17p',
      },
    });
  });

  test.each<[string, Partial<ServerTarget>, string]>([
    ['an address that is an ssh option', { address: '-oProxyCommand=id' }, 'address'],
    ['an address with a space', { address: 'a b' }, 'address'],
    ['an empty address', { address: '' }, 'address'],
    ['an address with a quote', { address: "a'b" }, 'address'],
    ['an alias that is an ssh option', { hostKeyAlias: '-x' }, 'hostKeyAlias'],
    ['an alias with a newline', { hostKeyAlias: 'a\nb' }, 'hostKeyAlias'],
    ['port 0', { port: 0 }, 'port'],
    ['port 65536', { port: 65_536 }, 'port'],
    ['a fractional port', { port: 22.5 }, 'port'],
    ['a user that is an ssh option', { sshUser: '-oX=y' }, 'sshUser'],
    ['an empty user', { sshUser: '' }, 'sshUser'],
    ['a user with a space', { sshUser: 'a b' }, 'sshUser'],
    ['a host key not pinned yet', { hostKey: null }, 'hostKey'],
    ['a host key with one field', { hostKey: 'ssh-ed25519' }, 'hostKey'],
    ['a host key of the wrong type', { hostKey: 'rm AAAA' }, 'hostKey'],
    ['a host key that is not base64', { hostKey: 'ssh-ed25519 AA;id' }, 'hostKey'],
    ['a host key with a quote', { hostKey: `ssh-ed25519 AA"` }, 'hostKey'],
  ])(
    "High: %s is notConfigured, naming the field (bug: a value that ssh takes for an option ('-oProxyCommand=…'), that breaks out of a quoted line, or a half-set target running with a default standing in for the missing piece)",
    (_name, overrides, field) => {
      const result = checkTarget({ ...GOOD, ...overrides });
      expect(!result.ok && result.error.kind).toBe('notConfigured');
      expect(!result.ok && result.error.kind === 'notConfigured' && result.error.detail).toContain(
        field,
      );
    },
  );
});
