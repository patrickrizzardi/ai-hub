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

/** A live toolUse event on `sessionId`'s stream. */
const pushCall = async (
  server: ReturnType<typeof fakeSessionsServer>,
  sessionId: string,
  call: { id: string; name: string; label: string },
): Promise<void> =>
  server.socket.push({
    type: 'toolUse',
    sessionId,
    ...call,
    startedAt: '2026-10-30T12:00:00.000Z',
  });

/** A live toolResult event on the root's stream. */
const pushResult = async (
  server: ReturnType<typeof fakeSessionsServer>,
  result: { id: string; output: string; childSessionId?: string },
): Promise<void> =>
  server.socket.push({
    type: 'toolResult',
    sessionId: rootId,
    ok: true,
    durationMs: 3_200,
    ...result,
  });

/** The tool rows and dispatch cards on screen, top to bottom. */
const rowOrder = (): Array<string> =>
  screen
    .getAllByRole('button')
    .flatMap((button) => /Bash|Dispatched/.exec(button.textContent)?.[0] ?? []);

/** A hub whose transcripts hold the same calls the live test streamed, a result a page after its call. */
const reloadedServer = (): ReturnType<typeof fakeSessionsServer> =>
  fakeSessionsServer({
    [rootId]: [
      toolUseEntry(0, 't1', 'bun test server'),
      toolUseEntry(1, 'd1', 'dispatch_agent agent 2', dispatchName),
      toolResultEntry(2, 't1', '14 pass'),
      toolResultEntry(3, 'd1', '', { childSessionId: childId, durationMs: 100 }),
    ],
    [childId]: [toolUseEntry(0, 'c1', 'Read shared/x.ts', 'Read')],
  });

// Bug: a tool call stays "running" (or keeps offering Force send) after its result, a dispatch result leaves a plain row or a second card instead of the child's card, or a reload (a call and its result on different pages) shows other rows than the live view. Tier: Medium (tool rows, dispatch card and reload of one stream).
test('tool calls stream in, a dispatch result becomes the child card, and a reload shows the same rows', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();

  await pushCall(server, rootId, { id: 't1', name: 'Bash', label: 'bun test server' });
  const row = await screen.findByRole('button', { name: /Bash.*bun test server/ });
  expect(within(row).getByLabelText('Running')).toBeDefined();

  // a message waiting on a running call can be forced through; once the call answers it cannot
  await user.type(screen.getByRole('textbox', { name: 'Message planner' }), 'skip e2e');
  await user.keyboard('{Control>}{Enter}{/Control}');
  await screen.findByRole('button', { name: 'Force send' });

  await pushResult(server, { id: 't1', output: '14 pass' });
  expect(within(row).getByText('done')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Force send' })).toBeNull();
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
  await pushCall(server, rootId, { id: 'd1', name: dispatchName, label: 'dispatch_agent agent 2' });
  await screen.findByRole('button', { name: /dispatch_agent agent 2/ });
  expect(screen.queryByRole('button', { name: /Dispatched/ })).toBeNull();
  await pushCall(server, childId, { id: 'c1', name: 'Read', label: 'Read shared/x.ts' });
  await pushResult(server, { id: 'd1', output: '', childSessionId: childId });
  const card = await screen.findByRole('button', { name: /Dispatched/ });
  expect(card.textContent).toContain('recon');
  expect(card.textContent).toContain('▸ Read shared/x.ts');
  expect(card.textContent).toContain('1 steps');
  expect(screen.getAllByRole('button', { name: /Dispatched/ })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /dispatch_agent agent 2/ })).toBeNull();
  const liveOrder = rowOrder();
  expect(liveOrder).toEqual(['Bash', 'Dispatched']);

  // the same calls reloaded from the transcript: the result is on a later entry than its call
  cleanup();
  render(
    <SessionsHarness transport={reloadedServer().transport} entry={`/sessions?id=${rootId}`} />,
  );
  const again = await screen.findByRole('button', { name: /Bash.*bun test server/ });
  const reloadedCard = await screen.findByRole('button', { name: /Dispatched/ });
  expect(rowOrder()).toEqual(liveOrder);
  expect(within(again).getByText('done')).toBeDefined();
  await user.click(again);
  expect(screen.getByText('14 pass')).toBeDefined();
  expect(reloadedCard.textContent).toContain('1 steps');
});
