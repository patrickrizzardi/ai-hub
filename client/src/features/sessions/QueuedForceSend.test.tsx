import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness } from './testServer';

afterEach(cleanup);

// Bug: a message sent while the agent waits on its agents (wait_for_agents) queues with no Force send, because the page found no running tool call for it, though the hub can stop the wait. Tier: Medium (the queued-message flow).
test('a message sent while the agent waits on its agents can be forced through', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  const box = await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, { state: 'waiting' }),
  });

  await user.type(box, 'skip the e2e suite');
  await user.keyboard('{Control>}{Enter}{/Control}');
  await screen.findByText('You · queued');
  expect(screen.getByText(/^waiting on its agents, /)).toBeDefined();

  await user.click(await screen.findByRole('button', { name: 'Force send' }));
  expect(server.socket.sent.at(-1)).toEqual({
    type: 'send',
    sessionId: rootId,
    interrupt: true,
    clientId: expect.any(String),
  });
});
