import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import {
  childEntry,
  fakeSessionsServer,
  rootId,
  sessionEntry,
  SessionsHarness,
} from './testServer';

afterEach(cleanup);

const treeReads = (server: ReturnType<typeof fakeSessionsServer>): number =>
  server.requests.filter((request) => request.path.endsWith('/tree')).length;

// Bug: a session row pushed over the socket (an agent finishing, a rule edited) never reaches the tree or the header, so they stay as the page loaded until a reload. Tier: Medium (live sync of a session's state).
test('a pushed session row updates the tree and the stale marker with no refetch', async () => {
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const tree = await screen.findByRole('listbox', { name: 'Agents' });
  expect(within(tree).getByRole('option', { name: /recon/ }).textContent).toContain('▸ Working');
  expect(screen.getByText('Prompt fixed at start')).toBeDefined();
  const readsBefore = treeReads(server);

  await server.socket.open();
  expect(server.socket.sent).toEqual([
    { type: 'subscribe', sessionId: rootId },
    { type: 'subscribe', sessionId: childEntry().id },
  ]);
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: childEntry({ state: 'idle', lastOutcome: 'finished' }),
  });
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, {
      stale: true,
      staleItems: [{ kind: 'rule', id: 7, name: 'testing' }],
    }),
  });

  expect(within(tree).getByRole('option', { name: /recon/ }).textContent).toContain('Done');
  expect(screen.getByText('Stale · 1 edited')).toBeDefined();
  expect(treeReads(server)).toBe(readsBefore);
});

// Bug: Force send sends the queued text again (the agent receives it twice) or sends no interrupt (the step is never stopped), or the nudge the hub injected never shows. Tier: Medium (the queued-message flow and the live notice).
test('a message sent mid-turn queues, Force send interrupts with no text, and a nudge shows', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  await user.type(
    await screen.findByRole('textbox', { name: 'Message planner' }),
    'skip the e2e suite',
  );
  await server.socket.open();
  await user.keyboard('{Control>}{Enter}{/Control}');
  expect(server.socket.sent.at(-1)).toEqual({
    type: 'send',
    sessionId: rootId,
    text: 'skip the e2e suite',
  });

  // the agent is mid-turn, so the message waits and says what for
  await screen.findByText('You · queued');
  await server.socket.acked();
  await user.click(screen.getByRole('button', { name: 'Force send' }));
  expect(server.socket.sent.at(-1)).toEqual({
    type: 'send',
    sessionId: rootId,
    interrupt: true,
  });

  // the new turn hands over the queued message under the id the hub acked it with
  await server.socket.push({ type: 'messageDelivered', sessionId: rootId, id: 'msg-1' });
  expect(screen.queryByText('You · queued')).toBeNull();
  expect(screen.getAllByText('skip the e2e suite')).toHaveLength(1);

  await server.socket.push({
    type: 'nudge',
    sessionId: rootId,
    kind: 'run',
    text: 'This run has been going a long time.',
  });
  expect(await screen.findByText(/Run-time nudge: This run has been going/)).toBeDefined();
});

// Bug: a send on a half-open socket reports success, so the draft is cleared and the message is lost with no sign. Tier: Medium (the Composer's not-sent flow).
test('a send while the socket is not open keeps the draft and says nothing was sent', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const box = await screen.findByRole('textbox', { name: 'Message planner' });
  await user.type(box, 'are you there');
  await server.socket.open();
  server.socket.readyState = 2;
  const sentBefore = server.socket.sent.length;
  await user.keyboard('{Control>}{Enter}{/Control}');

  expect(server.socket.sent).toHaveLength(sentBefore);
  expect(await screen.findByText(/nothing was sent/)).toBeDefined();
  expect((box as HTMLTextAreaElement).value).toBe('are you there');
});
