import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness } from './testServer';

afterEach(cleanup);

const openWaitingSession = async (
  server: ReturnType<typeof fakeSessionsServer>,
): Promise<HTMLElement> => {
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  const box = await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, { state: 'waiting' }),
  });
  return box;
};

const lastClientId = (server: ReturnType<typeof fakeSessionsServer>): unknown =>
  server.socket.sent.at(-1)?.['clientId'];

test("Medium: a refused Force send leaves the pending send its own ack (bug: the textless Force send had no awaiting entry, so its error took the oldest real send's and later acks landed one bubble early)", async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  const box = await openWaitingSession(server);

  await user.type(box, 'first');
  await user.keyboard('{Control>}{Enter}{/Control}');
  await server.socket.acked();
  server.socket.mute = true;
  await user.type(box, 'second');
  await user.keyboard('{Control>}{Enter}{/Control}');
  const secondClientId = lastClientId(server);

  const [forceFirst] = await screen.findAllByRole('button', { name: 'Force send' });
  if (forceFirst === undefined) {
    throw new Error('Force send is not offered');
  }
  await user.click(forceFirst);
  await server.socket.push({
    type: 'error',
    message: 'No such session',
    clientId: lastClientId(server),
  });
  await server.socket.push({
    type: 'sent',
    sessionId: rootId,
    id: 'msg-2',
    clientId: secondClientId,
  });
  await server.socket.push({ type: 'messageDelivered', sessionId: rootId, id: 'msg-2' });

  expect(screen.getAllByText('You · queued')).toHaveLength(1);
  expect(screen.getAllByText('No such session').length).toBeGreaterThan(0);
  expect(screen.queryByText(/not delivered/)).toBeNull();
});

test('Medium: an unreadable reply to a send is shown against that send, not ignored (bug: a sent frame failing its schema was dropped, the send stayed queued for good and later replies landed on the wrong bubble)', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  const box = await openWaitingSession(server);

  server.socket.mute = true;
  await user.type(box, 'hello');
  await user.keyboard('{Control>}{Enter}{/Control}');
  await screen.findByText('You · queued');
  await server.socket.push({ type: 'sent', sessionId: rootId, clientId: lastClientId(server) });

  expect((await screen.findAllByText(/could not read/)).length).toBeGreaterThan(0);
  expect(screen.queryByText('You · queued')).toBeNull();
});
