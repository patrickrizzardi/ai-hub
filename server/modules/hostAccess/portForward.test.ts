import { describe, expect, test } from 'bun:test';
import {
  forwardKey,
  forwardOperand,
  forwardSocketPath,
  isForwardableHost,
  LOOPBACK_HOST,
} from './portForward';

describe('High: a forward to a host behind the server (bug: a character in the host that ends the `ssh -L` operand early, so the forward goes elsewhere)', () => {
  test.each(['db.internal', 'db-1.eu-west-1.rds.amazonaws.com', '10.0.3.7', 'a'])(
    'takes %s as a host',
    (host) => {
      expect(isForwardableHost(host)).toBe(true);
    },
  );

  test.each(['', 'db:5432', 'db/x', 'a b', '-db', 'db-', '[::1]', 'db\n', '$(id)', 'a;b'])(
    'refuses %j as a host',
    (host) => {
      expect(isForwardableHost(host)).toBe(false);
    },
  );

  test('keeps the loopback forward as it was and tells another host apart', () => {
    expect(forwardSocketPath('/tmp/c-1', 8000)).toBe('/tmp/c-1/fwd-8000.sock');
    expect(forwardSocketPath('/tmp/c-1', 8000, LOOPBACK_HOST)).toBe('/tmp/c-1/fwd-8000.sock');
    expect(forwardOperand('/tmp/s.sock', 8000)).toBe('/tmp/s.sock:127.0.0.1:8000');
    expect(forwardOperand('/tmp/s.sock', 5432, 'db.internal')).toBe('/tmp/s.sock:db.internal:5432');
    const first = forwardSocketPath('/tmp/c-1', 5432, 'db-a.internal');
    const second = forwardSocketPath('/tmp/c-1', 5432, 'db-b.internal');
    expect(first).not.toBe(second);
    expect(forwardKey(5432, 'db-a.internal')).not.toBe(forwardKey(5432, 'db-b.internal'));
    expect(forwardKey(8000)).toBe(forwardKey(8000, LOOPBACK_HOST));
  });
});
