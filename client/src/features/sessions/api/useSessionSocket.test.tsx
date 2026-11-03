import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';

import { SUBSCRIBE_BATCH_MAX } from '@shared/validation/Socket';

import { fakeSessionsServer, HubHarness } from '../testServer';
import { useSessionSocket } from './useSessionSocket';

afterEach(cleanup);

/** A tree bigger than two full subscribes, as a large dispatch tree is. */
const bigTree = Array.from(
  { length: 2 * SUBSCRIBE_BATCH_MAX + 1 },
  (_, n) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`,
);

const Follower = ({ follow }: { readonly follow: ReadonlyArray<string> }): null => {
  useSessionSocket({ follow });
  return null;
};

/** The subscribes sent since `from`, each frame's ids. */
const subscribes = (sent: ReadonlyArray<Record<string, unknown>>, from = 0): Array<Array<string>> =>
  sent
    .slice(from)
    .flatMap((frame) =>
      frame['type'] === 'subscribe' ? [frame['sessionIds'] as Array<string>] : [],
    );

// Bug: a tree of more than 30 sessions subscribed one frame per session, which the hub's message rate limit (30 per 10 s) answers by closing the socket on every open, so the page reconnects and refetches every second; or a reconnect that leaves part of the tree unsubscribed. Tier: Medium (live sync of a session tree), a bug that shipped.
test('a big tree is subscribed in a few frames on every open, each session once', async () => {
  const server = fakeSessionsServer();
  render(
    <HubHarness transport={server.transport} entry="/sessions">
      <Follower follow={bigTree} />
    </HubHarness>,
  );

  await server.socket.open();
  const first = subscribes(server.socket.sent);
  expect(first).toHaveLength(Math.ceil(bigTree.length / SUBSCRIBE_BATCH_MAX));
  expect(first.every((ids) => ids.length <= SUBSCRIBE_BATCH_MAX)).toBe(true);
  expect(first.flat()).toEqual(bigTree);

  const before = server.socket.sent.length;
  await server.socket.reconnect();
  const again = subscribes(server.socket.sent, before);
  expect(again).toHaveLength(first.length);
  expect(again.flat()).toEqual(bigTree);
});
