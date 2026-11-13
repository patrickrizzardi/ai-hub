import { describe, expect, test } from 'bun:test';
import { classifySshEnd } from './sshErrors';
import type { TransportError } from './transport';

/*
 * High tier (untrusted input: a remote host's words decide which TransportError a caller acts on).
 * Bug caught: a refusal read as "unreachable" (a caller retries a denied login forever), an
 * unreachable host read as a refusal, or a command's own failure (exit 1 with "Permission denied"
 * in its stderr) reported as a transport failure.
 */

const KEY_FOLDER = '/tmp/hub-host-access-1000';

describe('classifySshEnd', () => {
  test.each<[string, string, TransportError['kind']]>([
    ['bun@h: Permission denied (publickey).', 'wrong key', 'refused'],
    ['Host key verification failed.', 'host key mismatch', 'refused'],
    ['@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @', 'host key changed', 'refused'],
    ['Load key "/k": bad permissions', 'unusable key file', 'refused'],
    ['ssh: connect to host h port 22: Connection refused', 'closed port', 'unreachable'],
    ['ssh: Could not resolve hostname h: Name or service not known', 'no DNS', 'unreachable'],
    ['ssh: connect to host h port 22: No route to host', 'no route', 'unreachable'],
    ['kex_exchange_identification: read: Connection reset by peer', 'dropped', 'unreachable'],
    ['Connection closed by 10.0.0.1 port 22', 'closed', 'unreachable'],
    ['something ssh never says before', 'unknown 255', 'unreachable'],
    ['', 'silent 255', 'unreachable'],
  ])('255 with %j (%s) is %s', (stderr, _case, kind) => {
    expect(classifySshEnd(255, stderr)?.kind).toBe(kind);
  });

  // Bug caught: every nonzero exit read as a transport failure.
  test.each([0, 1, 2, 126, 127, 254])(
    "exit %i is the command's own end, even with ssh words",
    (code) => {
      expect(classifySshEnd(code, 'Permission denied\nConnection refused')).toBeNull();
    },
  );

  // Bug caught: a failure's detail leaking the key folder's path, or growing without bound.
  test('the detail names no private path and is cut short', () => {
    const error = classifySshEnd(
      255,
      `Warning: ${KEY_FOLDER}/known_hosts: ${'x'.repeat(1000)}\nsecond line`,
      [KEY_FOLDER],
    );
    const detail = error !== null && 'detail' in error ? error.detail : '';
    expect(detail).toContain('<hub-only>/known_hosts');
    expect(detail).not.toContain(KEY_FOLDER);
    expect(detail.length).toBeLessThanOrEqual(300);
    expect(detail).not.toContain('second line');
  });
});
