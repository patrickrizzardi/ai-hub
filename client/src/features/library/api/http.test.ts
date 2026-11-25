import { expect, test } from 'bun:test';

import { ApiError, makeRequest, NO_ANSWER_STATUS, UNREACHABLE_MESSAGE } from './http';
import type { Transport } from './http';

/** A fetch that rejects the way the browser's does: a TypeError when the connection drops, the signal's reason on abort. */
const droppingTransport: Transport = {
  openSocket: null,
  fetch: async (_input, init) => {
    if (init?.signal?.aborted === true) {
      throw init.signal.reason;
    }
    throw new TypeError('Failed to fetch');
  },
};

// Bug: a dropped connection rejected with a bare TypeError, so a caller reading `error.issues` or
// `error.status` crashed; an abort must stay the signal's own reason, not become a network error.
// Tier: Medium (the contract every feature's request goes through).
test('makeRequest turns a dropped connection into an ApiError and keeps an abort as its reason', async () => {
  const request = makeRequest(droppingTransport);

  const dropped = await request('GET', '/anything').catch((error: unknown) => error);
  expect(dropped).toBeInstanceOf(ApiError);
  expect(dropped).toMatchObject({
    status: NO_ANSWER_STATUS,
    message: UNREACHABLE_MESSAGE,
    issues: [],
  });

  const reason = new Error('The user left the page');
  const controller = new AbortController();
  controller.abort(reason);
  const aborted = await request('GET', '/anything', undefined, { signal: controller.signal }).catch(
    (error: unknown) => error,
  );
  expect(aborted).toBe(reason);
});
