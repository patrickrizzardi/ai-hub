import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { SessionQuestionView } from '@shared/validation/SessionQuestion';
import type { TranscriptEntry, TranscriptMessage } from '@shared/validation/Transcript';

import {
  fakeSessionsServer,
  rootId,
  sessionEntry,
  SessionsHarness,
  stored,
  toolResultEntry,
  toolUseEntry,
} from './testServer';
import { sessionQuestion } from './sessionQuestionFixture';

afterEach(cleanup);

const cliPlaceholder = (index: number, text: string): TranscriptMessage => ({
  type: 'message',
  index,
  role: 'assistant',
  text,
  timestamp: '2026-10-30T12:00:00.000Z',
  midTurn: false,
  rulesAdded: false,
  interrupted: false,
  fromHub: false,
  synthetic: true,
});

const questionId = 'cccccccc-cccc-4ccc-8ccc-000000000001';
const asked = 'Which places should show that an agent is waiting on you?';
// the agent writes markdown; the card's accessible name is the words without the marks
const askedMarkdown = 'Which places should show that **an agent** is waiting on you?';

// Bug: the question an agent pushes never shows in its conversation, the header does not say the
// agent waits on you, Other's box does not open or lets an empty answer through, the answer sent is
// not what was ticked, the card stays a live form once answered, or the agent's markdown shows as
// literal asterisks. Tier: Medium (the answer flow,
// through the page with the hub mocked at the transport, its question arriving as a push).
test('a pushed question shows as a form where the agent stopped; ticking, Other and Submit send the answer and fold the card', async () => {
  const user = userEvent.setup();
  const held: Array<SessionQuestionView> = [];
  const server = fakeSessionsServer(
    {
      [rootId]: [
        stored(0, 'user', 'Add the waiting badge in phase 3.'),
        stored(1, 'assistant', 'It can go on any page that lists sessions.'),
        toolUseEntry(2, 'ask-1', 'ask_user_question', 'mcp__hub__ask_user_question'),
      ],
    },
    { pageLimit: 10, questions: { [rootId]: held } },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();
  await screen.findByText('It can go on any page that lists sessions.');

  // the hub stores the question, then pushes it and the session now waiting on you
  const question = sessionQuestion(questionId, {
    kind: 'multi',
    text: askedMarkdown,
    options: ['Sessions list', 'Activity bar'],
  });
  held.push(question);
  await server.socket.pushAll([
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(rootId, { state: 'waiting', askingOwner: true }),
    },
    { type: 'rowUpdated', kind: 'question', row: question },
  ]);

  const form = await screen.findByRole('form', { name: asked });
  expect(screen.getAllByText('Waiting on you').length).toBeGreaterThanOrEqual(2);
  // the question is markdown: bold becomes an element, not literal asterisks
  expect(within(form).getByText('an agent').tagName).toBe('STRONG');
  // the waiting call gives way to the card
  expect(screen.queryByText('ask_user_question')).toBeNull();
  const submit = within(form).getByRole('button', { name: 'Submit' });
  expect(within(form).getByText('Pick one or more')).toBeDefined();

  await user.click(within(form).getByRole('checkbox', { name: 'Sessions list' }));
  await user.click(within(form).getByRole('checkbox', { name: /^Other/ }));
  const box = within(form).getByRole('textbox', { name: 'Your answer' });
  expect(document.activeElement).toBe(box);
  expect((submit as HTMLButtonElement).disabled).toBe(true);
  expect(within(form).getByText('Type your answer to submit')).toBeDefined();

  await user.type(box, 'The **browser tab** title');
  expect(within(form).getByText('planner continues when you submit')).toBeDefined();
  await user.click(submit);

  const answered = await screen.findByRole('group', { name: `planner asked ${asked} Answered` });
  expect(within(answered).getByText('Other:', { exact: false })).toBeDefined();
  // the owner's words show as markdown too, while the agent is sent them as typed
  expect(within(answered).getByText('browser tab').tagName).toBe('STRONG');
  expect(server.requests.filter((request) => request.method === 'POST')).toEqual([
    {
      method: 'POST',
      path: `/questions/${questionId}/answer`,
      body: { picked: [0], text: 'The **browser tab** title' },
    },
  ]);
  expect(screen.queryByRole('form', { name: asked })).toBeNull();
});

test('a question call that carried discussFirst words shows them as the agent reply, not a question card', async () => {
  const server = fakeSessionsServer(
    {
      [rootId]: [
        stored(0, 'user', 'Plan the queue.'),
        toolUseEntry(1, 'ask-1', 'ask_user_question', 'mcp__hub__ask_user_question'),
        toolResultEntry(2, 'ask-1', 'Not asked: the agent wants to discuss first.', {
          discussFirst: 'Before I ask: do you want the queue in Postgres at all?',
        }),
      ],
    },
    { pageLimit: 10 },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  await screen.findByText('Before I ask: do you want the queue in Postgres at all?');
  expect(screen.queryByText('Not asked: the agent wants to discuss first.')).toBeNull();
  expect(screen.queryByText('ask_user_question')).toBeNull();
  expect(screen.queryByRole('group', { name: /asked/ })).toBeNull();
  expect(screen.queryByRole('form')).toBeNull();
});

test('a stored CLI placeholder reply shows labelled as a CLI placeholder and never as the final answer', async () => {
  const server = fakeSessionsServer(
    {
      [rootId]: [stored(0, 'user', 'Anything else?'), cliPlaceholder(1, 'No response requested.')],
    },
    { pageLimit: 10 },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  await screen.findByText('No response requested.');
  expect(screen.getByText('CLI placeholder')).toBeDefined();
  expect(screen.queryByText('Final answer')).toBeNull();
});

test('a question answered by a chat message reads as what you typed in chat', async () => {
  const typed =
    'Neither: use the existing queue, and keep the message long enough to wrap onto a second line.';
  const server = fakeSessionsServer(
    {
      [rootId]: [
        stored(0, 'user', 'Plan the queue.'),
        toolUseEntry(1, 'ask-1', 'ask_user_question', 'mcp__hub__ask_user_question'),
        toolResultEntry(2, 'ask-1', 'answered', { questionId }),
      ],
    },
    {
      pageLimit: 10,
      questions: {
        [rootId]: [
          sessionQuestion(questionId, {
            state: 'answered',
            closedAt: '2026-10-30T12:05:00.000Z',
            answer: { picked: [], text: typed, typedInChat: true },
          }),
        ],
      },
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const card = await screen.findByRole('group', { name: /Answered in chat/ });
  expect(within(card).getByText('You typed')).toBeDefined();
  expect(within(card).getByText(typed)).toBeDefined();
  expect(within(card).queryByText(/Other:/)).toBeNull();
});

test('a live question call that carries discussFirst words shows them as the agent reply at once', async () => {
  const server = fakeSessionsServer(
    { [rootId]: [stored(0, 'user', 'Plan the queue.')] },
    {
      pageLimit: 10,
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();
  await screen.findByText('Plan the queue.');

  await server.socket.push({
    type: 'toolUse',
    sessionId: rootId,
    id: 'ask-live',
    name: 'mcp__hub__ask_user_question',
    label: 'ask_user_question',
    startedAt: '2026-10-30T12:00:00.000Z',
  });
  await server.socket.push({
    type: 'toolResult',
    sessionId: rootId,
    id: 'ask-live',
    ok: true,
    output: 'Not asked: the agent wants to discuss first.',
    durationMs: 12,
    discussFirst: 'Before I ask: is Postgres even the right home for the queue?',
  });

  await screen.findByText('Before I ask: is Postgres even the right home for the queue?');
  expect(screen.queryByText('ask_user_question')).toBeNull();
  expect(screen.queryByRole('form')).toBeNull();
});

test('a CLI placeholder the server stores during a turn arrives at turn end labelled as a placeholder, never as the final answer', async () => {
  const entries: Array<TranscriptEntry> = [stored(0, 'user', 'Anything else?')];
  const server = fakeSessionsServer({ [rootId]: entries }, { pageLimit: 10 });
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();
  await screen.findByText('Anything else?');

  entries.push(cliPlaceholder(1, 'No response requested.'));
  await server.socket.push({
    type: 'turnEnd',
    sessionId: rootId,
    isError: false,
    cancelled: false,
    durationMs: 1_000,
    inputTokens: 10,
    outputTokens: 5,
  });

  await screen.findByText('No response requested.');
  expect(screen.getByText('CLI placeholder')).toBeDefined();
  expect(screen.queryByText('Final answer')).toBeNull();
});
