import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { sessionKeys } from './api/cache';
import type { SessionTreeEntry } from './api/types';
import {
  childEntry,
  childId,
  fakeSessionsServer,
  receiverEntry,
  receiverId,
  refusedAgentId,
  refusedHandoverMessage,
  refusedStartMessage,
  rootId,
  sessionEntry,
  SessionsHarness,
  stored,
  toolResultEntry,
  toolUseEntry,
} from './testServer';

afterEach(cleanup);

const treeReads = (server: ReturnType<typeof fakeSessionsServer>): number =>
  server.requests.filter((request) => request.path.endsWith('/tree')).length;

// Bug: a session row pushed over the socket (an agent finishing, a rule edited) never reaches the tree or the header, so they stay as the page loaded until a reload. Tier: Medium (live sync of a session's state).
test('a pushed session row updates the tree with no refetch', async () => {
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const tree = await screen.findByRole('listbox', { name: 'Agents' });
  expect(within(tree).getByRole('option', { name: /recon/ }).textContent).toContain('▸ Working');
  const readsBefore = treeReads(server);

  await server.socket.open();
  expect(server.socket.sent).toEqual([
    { type: 'subscribe', sessionIds: [rootId, childEntry().id] },
  ]);
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: childEntry({ state: 'idle', lastOutcome: 'finished' }),
  });

  expect(within(tree).getByRole('option', { name: /recon/ }).textContent).toContain('Done');
  expect(treeReads(server)).toBe(readsBefore);
});

// Bug: picking an agent in the tree pours its whole conversation into the narrow pane, so one long answer buries everything else it did; or a finished agent's stored thinking never shows, or a reconnect to a server that renumbered the transcript (thinking joining it) repeats or skips entries. Tier: Medium (the agent pane's view of a selected agent, and its reload).
test("a picked agent's work shows in the pane folded to one line each, and a line opens to the whole of it", async () => {
  const user = userEvent.setup();
  const brief = stored(0, 'user', 'Re-check the seccomp profile against the new syscalls.');
  const findings = '## Findings\n\nThe profile still allows `ptrace`, which nothing uses.';
  // the transcript as a server that did not return thinking numbered it
  const transcripts = { [childId]: [brief, stored(1, 'assistant', findings)] };
  const server = fakeSessionsServer(transcripts);
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const tree = await screen.findByRole('listbox', { name: 'Agents' });
  await user.click(within(tree).getByRole('option', { name: /recon/ }));
  const pane = screen.getByRole('region', { name: 'Agents' });
  const briefRow = await within(pane).findByRole('button', {
    name: /Re-check the seccomp profile against/,
  });
  expect(briefRow.getAttribute('aria-expanded')).toBe('false');
  const answer = within(pane).getByRole('button', { name: /^.*Findings/ });
  expect(answer.getAttribute('aria-expanded')).toBe('false');
  expect(within(pane).queryByText(/which nothing uses/)).toBeNull();

  await user.click(answer);
  expect(within(pane).getByText(/which nothing uses/)).toBeDefined();

  // the server restarts counting thinking: the answer it held at 1 is now at 2
  await server.socket.open();
  transcripts[childId] = [
    brief,
    { type: 'thinking', index: 1, text: 'Check ptrace first.', timestamp: '2026-10-30T12:00:01Z' },
    stored(2, 'assistant', findings),
  ];
  await server.socket.reconnect();
  await within(pane).findByRole('button', { name: /Thinking/ });
  expect(within(pane).getAllByRole('button', { name: /^.*Findings/ })).toHaveLength(1);
  expect(within(pane).getAllByRole('button', { name: /Re-check the seccomp/ })).toHaveLength(1);
});

// Bug: Force send sends the queued text again (the agent receives it twice) or sends no interrupt (the step is never stopped), or the nudge the hub injected never shows, or a message another agent sent shows only once the turn ends. Tier: Medium (the queued-message flow and the live notice).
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

  // a message another agent sent it (a report) shows as it is delivered, with its sender
  await server.socket.push({
    type: 'messageDelivered',
    sessionId: rootId,
    id: 'w1',
    text: 'The lockfile is clean.',
    from: { kind: 'session', sessionId: childId },
  });
  expect(await screen.findByText('The lockfile is clean.')).toBeDefined();
  expect(screen.getByText('Message from recon')).toBeDefined();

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

/**
 * A dispatch call announced as the model begins writing it, by name, then whole: one row, which
 * takes the whole call's step.
 */
const announcedTwice = async (
  server: ReturnType<typeof fakeSessionsServer>,
  id: string,
): Promise<void> => {
  await pushCall(server, rootId, { id, name: dispatchName, label: 'dispatch_agent' });
  await screen.findByRole('button', { name: /dispatch_agent/ });
  await pushCall(server, rootId, { id, name: dispatchName, label: 'dispatch_agent agent 2' });
  await screen.findByRole('button', { name: /dispatch_agent agent 2/ });
  expect(screen.getAllByRole('button', { name: /dispatch_agent/ })).toHaveLength(1);
};

/** The tool rows and dispatch cards on screen, top to bottom. */
const rowOrder = (): Array<string> =>
  screen
    .getAllByRole('button')
    .flatMap((button) => /Bash|Dispatched/.exec(button.textContent)?.[0] ?? []);

// A dispatched agent's report as wait_for_agents hands it back, longer than any other tool output
// is kept, its last line past where that cut would fall.
const reportStatus = `Session ${childId}: finished. Ran 21.2 s, used 19,487 tokens.`;
const reportLastLine = 'Not done: the e2e lane, which needs a browser.';
const report = `${reportStatus}\nIts closing reply:\n${'The work, at length. '.repeat(200)}\n\n${reportLastLine}`;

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

// Bug: a tool call stays "running" (or keeps offering Force send) after its result, or a call is shown only once the model has finished writing its input. Tier: Medium (a tool row of the session stream).
test('a tool call runs, a message waiting on it can be forced, and its result ends both', async () => {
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
});

// Bug: a dispatch result leaves a plain row or a second card instead of the child's card, or a dispatch announced twice shows twice. Tier: Medium (the dispatch card of the session stream).
test('a dispatch is one row from the moment the model begins writing it, then the child card', async () => {
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();

  // a dispatch is a row from the moment the model begins writing it, one row however often it is
  // announced, until its result names the session, then the card of that session
  await announcedTwice(server, 'd1');
  expect(screen.queryByRole('button', { name: /Dispatched/ })).toBeNull();
  await pushCall(server, childId, { id: 'c1', name: 'Read', label: 'Read shared/x.ts' });
  await pushResult(server, { id: 'd1', output: '', childSessionId: childId });
  const card = await screen.findByRole('button', { name: /Dispatched/ });
  expect(card.textContent).toContain('recon');
  expect(card.textContent).toContain('▸ Read shared/x.ts');
  expect(card.textContent).toContain('1 steps');
  expect(screen.getAllByRole('button', { name: /Dispatched/ })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /dispatch_agent agent 2/ })).toBeNull();
});

// Bug: a reload (a call and its result on different pages) shows other rows than the live view. Tier: Medium (a stream reloaded from its transcript).
test('a reload shows the rows the live view showed: the call, its result and the child card', async () => {
  const user = userEvent.setup();
  render(
    <SessionsHarness transport={reloadedServer().transport} entry={`/sessions?id=${rootId}`} />,
  );
  const again = await screen.findByRole('button', { name: /Bash.*bun test server/ });
  const reloadedCard = await screen.findByRole('button', { name: /Dispatched/ });
  expect(rowOrder()).toEqual(['Bash', 'Dispatched']);
  expect(within(again).getByText('done')).toBeDefined();
  await user.click(again);
  expect(screen.getByText('14 pass')).toBeDefined();
  expect(reloadedCard.textContent).toContain('1 steps');
});

// Bug: an opened wait_for_agents row shows the agent's report as one block of machine output in a
// short scrolling well, so its status line is not set apart and its end (the done / not-done
// checklist) is out of sight. Tier: Medium (a tool row of the session stream).
test("an opened wait_for_agents row reads the agent's report whole, under its status line", async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer({
    [rootId]: [
      toolUseEntry(0, 'w1', 'wait_for_agents', 'mcp__hub__wait_for_agents'),
      toolResultEntry(1, 'w1', report),
    ],
  });
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  const wait = await screen.findByRole('button', { name: /wait_for_agents/ });
  expect(screen.queryByText(reportLastLine)).toBeNull();
  await user.click(wait);
  expect(screen.getByText(reportStatus)).toBeDefined();
  expect(screen.getByText(reportLastLine)).toBeDefined();
});

/** The last send the page made: the subscribe it follows a new session with comes after it. */
const lastSend = (
  server: ReturnType<typeof fakeSessionsServer>,
): Record<string, unknown> | undefined =>
  [...server.socket.sent].reverse().find((frame) => frame['type'] === 'send');

/**
 * No project is the project select's first option: the start carries no projectId, and the session
 * the hub creates shows "no project" in its header.
 */
const startOnNoProject = async (
  user: ReturnType<typeof userEvent.setup>,
  server: ReturnType<typeof fakeSessionsServer>,
): Promise<void> => {
  await user.click(screen.getByRole('button', { name: 'New session' }));
  await user.click(screen.getByRole('radio', { name: /^planner/ }));
  await user.click(screen.getByRole('combobox'));
  await user.click(await screen.findByRole('option', { name: /^No project/ }));
  act(() => {
    screen.getByRole('textbox', { name: 'First message' }).focus();
  });
  await user.paste('Run the release');
  await user.keyboard('{Control>}{Enter}{/Control}');
  expect(lastSend(server)).toEqual({ type: 'send', agentId: 3, text: 'Run the release' });
  await server.socket.acked();
  expect(await screen.findByRole('textbox', { name: 'Message planner' })).toBeDefined();
  expect(screen.getAllByText('no project').length).toBeGreaterThan(0);
};

// Bug: Start fires before an agent, a project and a message are set, starts in the wrong project, a No project start sends a project id anyway (or none of the session shows it has no project), a refused start loses the panel or what was typed, or the hub's ack never turns the draft into the session it created. Tier: Medium (the start flow: draft row, panel, send, ack).
test('a session starts from the panel, a refusal keeps what was typed, and the ack opens its conversation', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();

  // New session drafts a row at the top of the list and puts the panel where the conversation was
  await user.click(screen.getByRole('button', { name: 'New session' }));
  const [draftRow] = within(screen.getByRole('listbox', { name: 'Sessions' })).getAllByRole(
    'option',
  );
  expect(draftRow?.textContent).toContain('Not started yet');
  expect(screen.queryByRole('textbox', { name: 'Message planner' })).toBeNull();

  // Start says what is missing, and sends nothing, until agent, project and message are all set
  const start = screen.getByRole('button', { name: 'Start session' });
  act(() => {
    start.focus();
  });
  expect((await screen.findByRole('tooltip')).textContent).toContain('Pick an agent first');
  const sentBefore = server.socket.sent.length;
  await user.click(start);
  expect(server.socket.sent).toHaveLength(sentBefore);

  // an agent the hub then refuses: the panel and the message stay, with the reason under them
  const first = screen.getByRole('textbox', { name: 'First message' });
  act(() => {
    first.focus();
  });
  await user.paste('Finish the Org page');
  await user.click(screen.getByRole('radio', { name: /^recon/ }));
  await user.click(screen.getByRole('button', { name: 'Start session' }));
  expect(lastSend(server)).toEqual({
    type: 'send',
    agentId: refusedAgentId,
    projectId: 1,
    text: 'Finish the Org page',
  });
  await server.socket.acked();
  expect(screen.getByText(refusedStartMessage)).toBeDefined();
  expect((first as HTMLTextAreaElement).value).toBe('Finish the Org page');

  // the planner works in two projects: it starts in the one of the session opened last, not its first
  await user.click(screen.getByRole('radio', { name: /^planner/ }));
  expect(screen.getByRole('combobox').textContent).toContain('ai-hub');
  act(() => {
    first.focus();
  });
  await user.keyboard('{Control>}{Enter}{/Control}');
  expect(lastSend(server)).toEqual({
    type: 'send',
    agentId: 3,
    projectId: 1,
    text: 'Finish the Org page',
  });
  await server.socket.acked();

  // the hub named the session: the draft is gone and the page shows its conversation
  expect(await screen.findByRole('textbox', { name: 'Message planner' })).toBeDefined();
  expect(screen.queryByText('Not started yet')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Start session' })).toBeNull();
  expect(screen.getAllByText('Finish the Org page')).toHaveLength(1);
  expect(
    within(screen.getByRole('listbox', { name: 'Sessions' }))
      .getAllByRole('option')
      .some((row) => row.getAttribute('aria-selected') === 'true'),
  ).toBe(true);

  await startOnNoProject(user, server);
});

/** Opens the start panel, picks the planner and writes `text`, ready for Ctrl+Enter. */
const draftPlannerStart = async (
  user: ReturnType<typeof userEvent.setup>,
  text: string,
): Promise<void> => {
  await user.click(screen.getByRole('button', { name: 'New session' }));
  await user.click(screen.getByRole('radio', { name: /^planner/ }));
  act(() => {
    screen.getByRole('textbox', { name: 'First message' }).focus();
  });
  await user.paste(text);
};

// Bug: a connection lost while a start is in flight leaves the panel on "Starting…" for good, or lets the start's reply be taken for another send's. Tier: Medium (the start's answer across a reconnect).
test('a reconnect while a start is in flight says it is not known whether it started, and Start works again', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();
  await draftPlannerStart(user, 'Plan the next phase');
  server.socket.mute = true;
  await user.keyboard('{Control>}{Enter}{/Control}');
  expect(screen.getByRole('button', { name: 'Start session' })).toBeDefined();

  await server.socket.reconnect();
  expect(screen.getByText(/not known whether the session started/)).toBeDefined();
  expect(screen.getByDisplayValue('Plan the next phase')).toBeDefined();

  // the old start is forgotten, so a second one is sent and answered
  server.socket.mute = false;
  await user.click(screen.getByRole('button', { name: 'Start session' }));
  await server.socket.acked();
  expect(await screen.findByRole('textbox', { name: 'Message planner' })).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Start session' })).toBeNull();
});

// Bug: a start's answer arriving after the user left its draft pulls them off the session they chose or closes a draft they reopened, a send made before the start loses its reply to it, or the new session never reaches the list. Tier: Medium (the start's lifetime against the draft that made it, and reply order).
test('a start answered after its draft was left changes nothing on screen, and an earlier send keeps its reply', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  const box = await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();
  server.socket.mute = true;

  // a message to the open session, then a start, neither answered yet
  act(() => {
    box.focus();
  });
  await user.paste('to the root');
  await user.keyboard('{Control>}{Enter}{/Control}');
  await draftPlannerStart(user, 'Plan the next phase');
  await user.keyboard('{Control>}{Enter}{/Control}');

  // leave for the session you were on, then open a fresh draft
  await user.click(screen.getByRole('option', { name: /Wire session/ }));
  expect(screen.getByRole('textbox', { name: 'Message planner' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'New session' }));

  // the hub answers in send order: the message first, then the start
  server.socket.mute = false;
  await server.socket.release();
  expect(screen.getByRole('button', { name: 'Start session' })).toBeDefined();
  expect(screen.queryByText('Starting the session…')).toBeNull();
  const rows = within(screen.getByRole('listbox', { name: 'Sessions' })).getAllByRole('option');
  expect(rows[0]?.textContent).toContain('Not started yet');
  expect(rows.some((row) => row.textContent.includes('Untitled session'))).toBe(true);
  expect(rows.some((row) => row.textContent.includes('Wire session'))).toBe(true);

  // back on the first session, its message is delivered by the id its own ack gave it
  await user.click(screen.getByRole('option', { name: /Wire session/ }));
  expect(screen.queryByRole('button', { name: 'Start session' })).toBeNull();
  await server.socket.push({ type: 'messageDelivered', sessionId: rootId, id: 'msg-1' });
  expect(screen.queryByText('You · queued')).toBeNull();
  expect(screen.getAllByText('to the root')).toHaveLength(1);
});

const turnEnd = {
  type: 'turnEnd',
  sessionId: rootId,
  isError: false,
  cancelled: false,
  durationMs: 1_000,
  inputTokens: 10,
  outputTokens: 5,
};

// Bug: Pause or Resume stays on screen when it cannot act, a message sent to a paused idle session shows as delivered instead of held, a held message offers Force send, or Resume leaves held bubbles that never resolve. Tier: Medium (pause flow across the pushed row, the queue and the delivery by id).
test('Pause holds the session, a message sent while held waits with no Force send, and Resume delivers it by id', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  const box = await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();
  await pushCall(server, rootId, { id: 't0', name: 'Bash', label: 'bun test' });

  // running: Pause is offered; nothing to resume
  expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Pause' }));
  expect(server.requests.at(-1)?.path).toBe(`/agent-controls/${rootId}/pause`);

  // pausing: the turn is still closing; the control says so and Stop now is offered
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, { pause: 'pausing' }),
  });
  const pausing = screen.getByRole('button', { name: 'Pausing…' });
  expect((pausing as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  // while pausing, Stop now cuts the running call short
  expect(screen.getByRole('button', { name: 'Stop now' })).toBeDefined();

  // a message sent now is held, and the running call offers no Force send for it
  act(() => {
    box.focus();
  });
  await user.paste('first held');
  await user.keyboard('{Control>}{Enter}{/Control}');
  expect(screen.getByText('Held until resumed')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Force send' })).toBeNull();

  // the turn closes and the session holds: Resume replaces the rest
  await server.socket.pushAll([
    turnEnd,
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(rootId, { pause: 'paused', state: 'idle' }),
    },
  ]);
  expect(screen.queryByRole('button', { name: 'Pausing…' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Resume' })).toHaveLength(1);

  // an idle paused session still holds what is sent: it is not shown as delivered
  await user.paste('second held');
  await user.keyboard('{Control>}{Enter}{/Control}');
  await server.socket.acked();
  expect(screen.getAllByText('Held until resumed')).toHaveLength(2);
  expect(screen.getAllByText('You · queued')).toHaveLength(2);

  // Resume: the pushed row clears the pause and the hub reports each held message by its id
  await user.click(screen.getByRole('button', { name: 'Resume' }));
  expect(server.requests.at(-1)?.path).toBe(`/agent-controls/${rootId}/resume`);
  await server.socket.pushAll([
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(rootId, { pause: 'none', state: 'running' }),
    },
    { type: 'messageDelivered', sessionId: rootId, id: 'msg-1' },
    { type: 'messageDelivered', sessionId: rootId, id: 'msg-2' },
  ]);
  expect(screen.queryByText('You · queued')).toBeNull();
  expect(screen.getAllByText('first held')).toHaveLength(1);
  expect(screen.getAllByText('second held')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Pause' })).toBeDefined();

  // idle and not paused: Pause still holds the next message, Stop and Kill have nothing to act on
  await server.socket.pushAll([
    turnEnd,
    { type: 'rowUpdated', kind: 'session', row: sessionEntry(rootId, { state: 'idle' }) },
  ]);
  expect(screen.getByRole('button', { name: 'Pause' })).toBeDefined();
  expect(screen.getByRole('button', { name: 'Stop' }).getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('button', { name: 'Kill' }).getAttribute('aria-disabled')).toBe('true');
  expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
});

// Bug (#700 item 6): a page loaded while a session was pausing has no live event of the open tool
// call, so the Pausing chip said "waiting for its tool call"; the session view names the tool.
// Tier: Medium (the chip the owner reads after a reload).
test('the Pausing chip names the tool from the session view when no call was seen live', async () => {
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await screen.findByRole('textbox', { name: 'Message planner' });
  await server.socket.open();
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, { pause: 'pausing', openToolName: 'Bash' }),
  });
  expect(screen.getByText('Pausing · waiting for Bash')).toBeDefined();
});

const getReads = (server: ReturnType<typeof fakeSessionsServer>): number =>
  server.requests.filter((request) => request.method === 'GET').length;

const treeIds = (client: QueryClient, rootOf: string): Array<string> =>
  (client.getQueryData<Array<SessionTreeEntry>>(sessionKeys.tree(rootOf)) ?? []).map(
    (row) => row.id,
  );

// Bug: a hand-over that lets an empty note through, or whose answered row is not swapped in (or is followed by a refetch), leaves the header showing Hand to… on a session the agent already holds; a take-back that leaves the session in the receiver's tree, or a hand-over that adds it without its agents or loses its cost, misreports who is running what. Tier: Medium (the hand-over user flow).
test('hand a session over with a note, then take it back: the header swaps with no refetch', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  // the receiver's tree is held, as when its session was open earlier
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(sessionKeys.tree(receiverId), [receiverEntry()]);
  render(
    <SessionsHarness
      transport={server.transport}
      entry={`/sessions?id=${rootId}`}
      client={client}
    />,
  );
  await screen.findByRole('button', { name: 'Hand to…' });
  expect(screen.getAllByText('$0.42').length).toBeGreaterThan(0);

  await user.click(await screen.findByRole('button', { name: 'Hand to…' }));
  const dialog = await screen.findByRole('dialog', { name: /^Hand .* to…$/ });
  const receiver = await within(dialog).findByRole('radio', { name: /executor/ });
  expect(receiver.getAttribute('aria-checked')).toBe('true');

  // no note, no hand-over: the button says so and sends nothing
  const handOver = within(dialog).getByRole('button', { name: 'Hand over' });
  expect(handOver.getAttribute('aria-disabled')).toBe('true');
  act(() => {
    handOver.focus();
  });
  expect((await screen.findByRole('tooltip')).textContent).toContain('Write the note first');
  await user.click(handOver);
  expect(server.requests.some((request) => request.method === 'POST')).toBe(false);

  await user.type(
    within(dialog).getByRole('textbox', { name: 'Note to executor' }),
    'Keep it moving',
  );
  expect(handOver.getAttribute('aria-disabled')).toBeNull();
  const readsBefore = getReads(server);
  await user.click(handOver);

  // the answered row is the header's: the tag and Take back replace Hand to…
  expect((await screen.findByText('Handed to executor')).tagName).toBe('SPAN');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Hand to…' })).toBeNull();
  expect(screen.getByText(/handed to executor/)).toBeDefined();
  expect(server.requests.at(-1)).toEqual({ method: 'POST', path: `/sessions/${rootId}/handover` });
  expect(getReads(server)).toBe(readsBefore);
  // the session joins the receiver's tree with the agent it dispatched, and keeps its cost
  expect(treeIds(client, receiverId)).toEqual([receiverId, rootId, childId]);
  expect(screen.getAllByText('$0.42').length).toBeGreaterThan(0);

  await user.click(screen.getByRole('button', { name: 'Take back' }));
  await screen.findByRole('button', { name: 'Hand to…' });
  expect(screen.queryByText('Handed to executor')).toBeNull();
  expect(screen.queryByText(/handed to executor/)).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(treeIds(client, receiverId)).toEqual([receiverId]);
  expect(server.requests.at(-1)).toEqual({
    method: 'DELETE',
    path: `/sessions/${rootId}/handover`,
  });
  expect(getReads(server)).toBe(readsBefore);
});

// Bug: a rename that does not reach the header and the list row, a retired session still listed under All (or missing from Retired), or Bring back that does not return it. Tier: Medium (the owner's session bookkeeping flow).
test('rename a session, retire it out of All into Retired, and bring it back', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  // the agent tree on the right names the session too, so the list is asked for by its name
  const listed = (name: RegExp): HTMLElement | null =>
    within(screen.getByRole('region', { name: 'Sessions' })).queryByRole('option', { name });
  await screen.findByRole('button', { name: 'Rename' });
  expect(listed(/Wire session sockets/)).not.toBeNull();

  await user.click(screen.getByRole('button', { name: 'Rename' }));
  const field = screen.getByRole('textbox', { name: 'Session name' });
  await user.clear(field);
  await user.type(field, 'Plan two');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Rename' });
  expect(listed(/Plan two/)).not.toBeNull();
  expect(server.requests.at(-1)).toEqual({ method: 'PATCH', path: `/sessions/${rootId}` });

  await user.click(screen.getByRole('button', { name: 'Retire' }));
  await screen.findByRole('button', { name: 'Bring back' });
  expect(listed(/Plan two/)).toBeNull();
  await user.click(screen.getByRole('button', { name: /^Retired/ }));
  expect(listed(/Plan two/)).not.toBeNull();

  await user.click(screen.getByRole('button', { name: 'Bring back' }));
  await screen.findByRole('button', { name: 'Retire' });
  expect(listed(/Plan two/)).toBeNull();
  await user.click(screen.getByRole('button', { name: /^All/ }));
  expect(listed(/Plan two/)).not.toBeNull();
});

// Bug: a refused hand-over closes the dialog or clears the note, so the owner retypes it and never learns why. Tier: Medium (the one error state a caller handles differently).
test('a refused hand-over shows the server reason under the buttons and keeps the note', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer({}, { refuseHandover: true });
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  await user.click(await screen.findByRole('button', { name: 'Hand to…' }));
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByRole('radio', { name: /executor/ });
  const note = within(dialog).getByRole('textbox', { name: 'Note to executor' });
  await user.type(note, 'Keep it moving');
  await user.click(within(dialog).getByRole('button', { name: 'Hand over' }));

  expect((await within(dialog).findByRole('status')).textContent).toBe(refusedHandoverMessage);
  expect((note as HTMLTextAreaElement).value).toBe('Keep it moving');
  expect(screen.queryByText(/^Handed to/)).toBeNull();
});

// Bug: the list opens by Recent, so a session that finished a minute ago sits above the ones working
// or waiting on you. Tier: Medium (the list's default order, as the owner sees it).
test('the list opens with the working session above an idle one that ran more recently', async () => {
  const server = fakeSessionsServer(
    {},
    {
      others: [
        sessionEntry('44444444-4444-4444-8444-444444444444', {
          title: 'Tidy the changelog',
          state: 'idle',
          lastOutcome: 'finished',
          lastRunAt: '2026-10-30T12:30:00.000Z',
        }),
      ],
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const list = await screen.findByRole('listbox', { name: 'Sessions' });
  await within(list).findByRole('option', { name: /Tidy the changelog/ });
  const rowTexts = within(list)
    .getAllByRole('option')
    .map((row) => row.textContent);
  const positionOf = (title: string): number => rowTexts.findIndex((text) => text.includes(title));
  expect(positionOf('Wire session sockets')).toBe(0);
  expect(positionOf('Tidy the changelog')).toBe(1);
});
