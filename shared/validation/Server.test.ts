import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { ServerCreateSchema, ServerPatchSchema, hostProblem } from './Server';

/*
 * The server fields (Server.ts), High tier (untrusted input that is later passed to ssh). Bug
 * caught: a host, port or user that ssh would read as an option (`-oProxyCommand=...`), as a
 * different address than the one shown (`127.1`, `0x7f.1`, `2130706433`), or that holds a space,
 * quote or control character; and an error that names the wrong field.
 */

describe('a host', () => {
  test.each([
    'example.com',
    'build-1.eu.example.com',
    'localhost',
    'a',
    '10.0.0.7',
    '255.255.255.255',
    '::1',
    '2001:db8::8a2e:370:7334',
    '::ffff:192.0.2.1',
    'x'.repeat(63),
  ])('%s is taken', (host) => {
    expect(hostProblem(host)).toBeNull();
  });

  test.each([
    '',
    '-oProxyCommand=sh',
    '-example.com',
    'example-.com',
    'exa mple.com',
    'a;b',
    'a$(id)',
    "a'b",
    'a\nb',
    'example.com.',
    'a..b',
    '.example.com',
    'under_score.example.com',
    '127.1',
    '0x7f.1',
    '0x7f000001',
    '2130706433',
    '1.2.3',
    '256.1.1.1',
    '01.2.3.4',
    '1.2.3.4.5',
    'fe80::1%eth0',
    '[::1]',
    ':::',
    '1:2:3:4:5:6:7:8:9',
    'x'.repeat(64),
    `${'a'.repeat(63)}.`.repeat(4),
  ])('%j is refused', (host) => {
    expect(hostProblem(host)).not.toBeNull();
  });
});

const issuesOf = (schema: v.GenericSchema, input: unknown): Array<[string, string]> => {
  const result = v.safeParse(schema, input);
  return result.success
    ? []
    : result.issues.map((issue): [string, string] => [v.getDotPath(issue) ?? '', issue.message]);
};

describe('the create and patch bodies', () => {
  const valid = { name: 'Build box', host: 'Build.Example.com ', sshUser: 'deploy' };

  test('are normalised: host trimmed and lowercased, port 22 and no risk acknowledged by default', () => {
    expect(v.parse(ServerCreateSchema, valid)).toEqual({
      name: 'Build box',
      host: 'build.example.com',
      port: 22,
      sshUser: 'deploy',
      riskAcknowledged: false,
    });
  });

  test.each([
    [{ host: 'a b' }, 'host'],
    [{ port: 0 }, 'port'],
    [{ port: 65_536 }, 'port'],
    [{ port: 22.5 }, 'port'],
    [{ port: '22' }, 'port'],
    [{ sshUser: '-oProxyCommand=x' }, 'sshUser'],
    [{ sshUser: 'Root' }, 'sshUser'],
    [{ sshUser: '' }, 'sshUser'],
    [{ sshUser: 'a'.repeat(33) }, 'sshUser'],
    [{ name: '   ' }, 'name'],
    [{ name: 'tab\there' }, 'name'],
    [{ name: 'n'.repeat(101) }, 'name'],
    [{ riskAcknowledged: 'yes' }, 'riskAcknowledged'],
    [{ extra: 1 }, 'extra'],
  ])('%j fails on its own field, %s', (change, path) => {
    expect(issuesOf(ServerCreateSchema, { ...valid, ...change }).map(([at]) => at)).toEqual([path]);
  });

  test('a patch needs at least one field, and takes the same limits', () => {
    expect(issuesOf(ServerPatchSchema, {})).toHaveLength(1);
    expect(issuesOf(ServerPatchSchema, { port: 65_535 })).toEqual([]);
    expect(issuesOf(ServerPatchSchema, { sshUser: '9bad' })[0]?.[0]).toBe('sshUser');
  });
});
