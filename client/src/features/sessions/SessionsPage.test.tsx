import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import {
  childEntry,
  childId,
  fakeSessionsServer,
  rootId,
  sessionEntry,
  SessionsHarness,
  toolResultEntry,
  toolUseEntry,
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
  // Force send is offered only while a tool call runs: until then there is no step to stop
  expect(screen.queryByRole('button', { name: 'Force send' })).toBeNull();
  await server.socket.push({
    type: 'toolUse',
    sessionId: rootId,
    id: 't0',
    name: 'Bash',
    label: 'bun test',
    startedAt: '2026-10-30T12:00:00.000Z',
  });
  await user.click(await screen.findByRole('button', { name: 'Force send' }));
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

const dispatchName = 'mcp__hub__dispatch_agent';

// Bug: a tool call stays "running" after its result, a dispatch result leaves a plain row (or a second card) instead of the child's card, or a reload shows different rows than the live view did. Tier: Medium (tool rows, dispatch card and reload of one stream).
test('tool calls stream in, a dispatch result becomes the child card, and a reload shows the same rows', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();

  const call = async (sessionId: string, id: string, name: string, label: string): Promise<void> =>
    server.socket.push({
      type: 'toolUse',
      sessionId,
      id,
      name,
      label,
      startedAt: '2026-10-30T12:00:00.000Z',
    });
  await call(rootId, 't1', 'Bash', 'bun test server');
  const row = await screen.findByRole('button', { name: /Bash.*bun test server/ });
  expect(within(row).getByLabelText('Running')).toBeDefined();

  await server.socket.push({
    type: 'toolResult',
    sessionId: rootId,
    id: 't1',
    ok: true,
    output: '14 pass',
    durationMs: 3_200,
  });
  expect(within(row).getByText('done')).toBeDefined();
  // the row's state and time explain themselves on keyboard focus (and hover)
  act(() => {
    row.focus();
  });
  expect((await screen.findByRole('tooltip')).textContent).toContain(
    'Finished without an error in 3.2s',
  );
  await user.click(row);
  expect(screen.getByText('14 pass')).toBeDefined();

  // a dispatch is a row until its result names the session, then the card of that session
  await call(rootId, 'd1', dispatchName, 'dispatch_agent agent 2');
  await screen.findByRole('button', { name: /dispatch_agent agent 2/ });
  expect(screen.queryByRole('button', { name: /Dispatched/ })).toBeNull();
  await call(childId, 'c1', 'Read', 'Read shared/x.ts');
  await server.socket.push({
    type: 'toolResult',
    sessionId: rootId,
    id: 'd1',
    ok: true,
    output: '',
    durationMs: 100,
    childSessionId: childId,
  });
  const card = await screen.findByRole('button', { name: /Dispatched/ });
  expect(card.textContent).toContain('recon');
  expect(card.textContent).toContain('▸ Read shared/x.ts');
  expect(card.textContent).toContain('1 steps');
  expect(screen.getAllByRole('button', { name: /Dispatched/ })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /dispatch_agent agent 2/ })).toBeNull();

  // the same calls reloaded from the transcript: the result is on a later entry than its call
  cleanup();
  const reloaded = fakeSessionsServer({
    [rootId]: [
      toolUseEntry(0, 't1', 'bun test server'),
      toolUseEntry(1, 'd1', 'dispatch_agent agent 2', dispatchName),
      toolResultEntry(2, 't1', '14 pass'),
      toolResultEntry(3, 'd1', '', { childSessionId: childId, durationMs: 100 }),
    ],
    [childId]: [toolUseEntry(0, 'c1', 'Read shared/x.ts', 'Read')],
  });
  render(<SessionsHarness transport={reloaded.transport} entry={`/sessions?id=${rootId}`} />);
  const again = await screen.findByRole('button', { name: /Bash.*bun test server/ });
  expect(within(again).getByText('done')).toBeDefined();
  await user.click(again);
  expect(screen.getByText('14 pass')).toBeDefined();
  const reloadedCard = await screen.findByRole('button', { name: /Dispatched/ });
  expect(reloadedCard.textContent).toContain('1 steps');
  expect(screen.getAllByRole('button', { name: /Dispatched/ })).toHaveLength(1);
});
