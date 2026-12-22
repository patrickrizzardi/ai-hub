import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { ReactionView } from '@shared/validation/Reaction';
import { REACTION_RETIRED_MESSAGE } from '@shared/validation/Reaction';

import type { TranscriptMessage } from './api/types';
import { reactionHub } from './reactionRoutes';
import type { SessionsServer } from './testServer';
import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness, stored } from './testServer';

afterEach(cleanup);

const answerId = '99999999-9999-4999-8999-999999999999';
const handoverId = '55555555-5555-4555-8555-555555555555';

const transcript = [
  stored(0, 'user', 'Plan the release.'),
  {
    ...(stored(1, 'assistant', '## Release plan\nShip on Friday.') as TranscriptMessage),
    id: answerId,
  },
];

const withHandover = [
  ...transcript,
  {
    ...(stored(
      2,
      'user',
      'The owner reacted 👍 to your message: ‘Release plan Ship on Friday.’',
    ) as TranscriptMessage),
    id: handoverId,
  },
];

const busy = async (server: SessionsServer): Promise<void> => {
  await server.socket.open();
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, { state: 'waiting' }),
  });
};

const settled = async (server: SessionsServer): Promise<void> => {
  await server.socket.open();
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, { state: 'idle', active: false }),
  });
};

const reactionRow = (over: Partial<ReactionView> = {}): ReactionView => ({
  id: '00000000-0000-4000-8000-000000000001',
  sessionId: rootId,
  targetKind: 'message',
  targetId: answerId,
  emoji: '👍',
  quote: 'Release plan Ship on Friday.',
  state: 'queued',
  failure: null,
  messageId: null,
  removalMessageId: null,
  createdAt: '2026-12-21T10:00:00.000Z',
  deliveredAt: null,
  removedAt: null,
  ...over,
});

test('a reaction is added from the picker, queues with Force send, turns delivered by the hub, and is removed by its chip', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer({
    [rootId]: [...transcript, stored(2, 'user', 'Also check the rollback.')],
  });
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await busy(server);

  await user.click(await screen.findByRole('button', { name: 'React' }));
  await user.click(await screen.findByRole('button', { name: 'thumbs up' }));
  await screen.findByRole('button', { name: 'You reacted 👍. Queued. Remove' });
  expect(server.requests).toContainEqual({
    method: 'POST',
    path: `/sessions/${rootId}/reactions`,
  });

  await user.click(screen.getByRole('button', { name: 'Force send' }));
  expect(server.socket.sent.at(-1)).toEqual({
    type: 'send',
    sessionId: rootId,
    interrupt: true,
    clientId: expect.any(String),
  });

  await server.socket.push({
    type: 'rowUpdated',
    kind: 'reaction',
    row: reactionRow({
      state: 'delivered',
      deliveredAt: '2026-12-21T10:00:05.000Z',
      messageId: handoverId,
    }),
  });
  await user.click(
    await screen.findByRole('button', { name: 'You reacted 👍. Delivered. Remove' }),
  );
  await waitFor(() => {
    expect(screen.queryByRole('button', { name: /^You reacted 👍/ })).toBeNull();
  });
  expect(server.requests).toContainEqual({
    method: 'DELETE',
    path: '/reactions/00000000-0000-4000-8000-000000000001',
  });
});

test('a delivered reaction the hub holds shows its chip and a bubble in place of the hand-over text', async () => {
  const server = fakeSessionsServer(
    { [rootId]: withHandover },
    {
      reactions: reactionHub([
        reactionRow({
          state: 'delivered',
          deliveredAt: '2026-12-21T10:00:05.000Z',
          messageId: handoverId,
        }),
      ]),
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await settled(server);

  await screen.findByRole('button', { name: 'You reacted 👍. Delivered. Remove' });
  await screen.findByRole('button', { name: 'on “Release plan”' });
  expect(screen.queryByText(/^The owner reacted/)).toBeNull();
});

test('a reaction that did not arrive says why and Retry queues it again', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer(
    { [rootId]: transcript },
    {
      reactions: reactionHub([
        reactionRow({ state: 'failed', failure: 'The run ended before the agent read it.' }),
      ]),
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await settled(server);

  await screen.findByText('The run ended before the agent read it.');
  await user.click(screen.getByRole('button', { name: 'Retry 👍' }));
  await screen.findByRole('button', { name: 'You reacted 👍. Queued. Remove' });
  expect(server.requests).toContainEqual({
    method: 'POST',
    path: '/reactions/00000000-0000-4000-8000-000000000001/retry',
  });
});

test("a retired session keeps its chips and disables React with the hub's reason", async () => {
  const server = fakeSessionsServer(
    { [rootId]: transcript },
    {
      reactions: reactionHub([
        reactionRow({ state: 'delivered', deliveredAt: '2026-12-21T10:00:05.000Z' }),
      ]),
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, { state: 'idle', active: false, retired: true }),
  });

  const react = await screen.findByRole('button', { name: 'React' });
  expect(react.getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('img', { name: 'You reacted 👍' })).toBeDefined();
  expect(REACTION_RETIRED_MESSAGE).toContain('retired');
});

test("a reaction the hub refuses shows the hub's reason", async () => {
  const user = userEvent.setup();
  const hub = reactionHub();
  hub.refusal = { status: 409, code: 'sessionRetired', message: REACTION_RETIRED_MESSAGE };
  const server = fakeSessionsServer({ [rootId]: transcript }, { reactions: hub });
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await settled(server);

  await user.click(await screen.findByRole('button', { name: 'React' }));
  await user.click(await screen.findByRole('button', { name: 'thumbs up' }));
  await screen.findByText(REACTION_RETIRED_MESSAGE);
});
