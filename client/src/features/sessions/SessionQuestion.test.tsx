import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

import {
  fakeSessionsServer,
  rootId,
  sessionEntry,
  SessionsHarness,
  stored,
  toolUseEntry,
} from './testServer';
import { sessionQuestion } from './sessionQuestionFixture';

afterEach(cleanup);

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
