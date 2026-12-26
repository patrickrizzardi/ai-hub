import { expect, test } from 'bun:test';

import { hostKeyReadFailure } from './bastionStage';

test('Medium: the advice about the security group follows only a host that could not be reached', () => {
  expect(
    hostKeyReadFailure({
      ok: false,
      kind: 'unreachable',
      message: 'connect ECONNREFUSED 52.18.4.77:22',
    }),
  ).toBe(
    'The hub could not read the host key: connect ECONNREFUSED 52.18.4.77:22. Check the host and port, and that the bastion’s security group lets the hub in.',
  );
  expect(
    hostKeyReadFailure({ ok: false, kind: 'blockedAddress', message: 'That address is blocked.' }),
  ).toBe('The hub could not read the host key: That address is blocked.');
});
