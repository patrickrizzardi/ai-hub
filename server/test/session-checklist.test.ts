import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { SessionChecklistSchema } from '../../shared/validation/SessionChecklist';
import { lineOfTodoWriteEntry } from '../modules/sessions/checklist/todoWrite';
import { startHarness } from './harness';
import type { Harness } from './harness';

let h: Harness;

const world = {
  user: 0,
  otherUser: 0,
  successor: '',
  predecessor: '',
  stranger: '',
  otherUsersSession: '',
  filedByPredecessor: 0,
  sentToChild: 0,
  acceptedByChild: 0,
  filedAndSentToChild: 0,
  filedByStranger: 0,
  withOwnSteps: 0,
  withReason: 0,
};

const todoWriteEntry = (
  todos: Array<{
    content: string;
    status: 'pending' | 'in_progress' | 'completed';
    activeForm: string;
  }>,
) => ({
  type: 'assistant',
  message: {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'toolu_1', name: 'TodoWrite', input: { todos } }],
  },
});

beforeAll(async () => {
  h = await startHarness();
  const { default: Session } = await import('../database/models/Session');
  const { default: Task } = await import('../database/models/Task');
  const { default: TaskEvent } = await import('../database/models/TaskEvent');
  const { default: TaskTodo } = await import('../database/models/TaskTodo');
  const { default: SessionMessage } = await import('../database/models/SessionMessage');
  world.user = await h.newUser();
  world.otherUser = await h.newUser();
  const accountId = await h.newAccount(world.user);
  const otherAccountId = await h.newAccount(world.otherUser);
  const session = async (extra: Record<string, unknown> = {}): Promise<string> => {
    const id = crypto.randomUUID();
    await Session.create({ id, accountId, userId: world.user, ...extra });
    return id;
  };
  world.predecessor = await session();
  world.successor = await session({ replacesSessionId: world.predecessor });
  await Session.update(
    { replacedBySessionId: world.successor },
    { where: { id: world.predecessor } },
  );
  world.stranger = await session();
  world.otherUsersSession = crypto.randomUUID();
  await Session.create({
    id: world.otherUsersSession,
    accountId: otherAccountId,
    userId: world.otherUser,
  });

  const card = async (title: string, extra: Record<string, unknown> = {}): Promise<number> =>
    (await Task.create({ userId: world.user, title, ...extra })).id;
  const filedBy = async (taskId: number, actorSessionId: string): Promise<void> => {
    await TaskEvent.create({
      taskId,
      userId: world.user,
      toStatus: 'backlog',
      actorKind: 'agent',
      actorSessionId,
    });
  };

  world.filedByPredecessor = await card('Filed before the hand-off');
  await filedBy(world.filedByPredecessor, world.predecessor);
  world.filedByStranger = await card('Filed by another session');
  await filedBy(world.filedByStranger, world.stranger);
  world.sentToChild = await card('Sent to a child');
  world.filedAndSentToChild = await card('Filed and sent');
  await filedBy(world.filedAndSentToChild, world.successor);

  const sentChild = await session({
    parentSessionId: world.successor,
    sentForTaskId: world.sentToChild,
  });
  await session({ parentSessionId: world.successor, sentForTaskId: world.filedAndSentToChild });
  const workingChild = await session({ parentSessionId: world.successor });
  world.acceptedByChild = await card('Accepted by a child', {
    status: 'inProgress',
    acceptedSessionId: workingChild,
  });
  await SessionMessage.create({
    sessionId: workingChild,
    subpath: '',
    uuid: crypto.randomUUID(),
    type: 'assistant',
    payload: todoWriteEntry([
      { content: 'Read the card', status: 'completed', activeForm: 'Reading the card' },
      { content: 'Build the tray', status: 'in_progress', activeForm: 'Building the tray' },
      { content: 'Run the tests', status: 'pending', activeForm: 'Running the tests' },
    ]),
  });

  world.withOwnSteps = await card('Working, no TodoWrite', {
    status: 'inProgress',
    acceptedSessionId: sentChild,
  });
  await TaskTodo.bulkCreate([
    { taskId: world.withOwnSteps, userId: world.user, text: 'First step', done: true, position: 0 },
    {
      taskId: world.withOwnSteps,
      userId: world.user,
      text: 'Second step',
      done: false,
      position: 1,
    },
  ]);
  world.withReason = await card('Blocked on the owner', {
    status: 'blocked',
    blockedBy: 'patrick',
    blockedReason: 'Approve the merge',
  });
  await TaskEvent.create({
    taskId: world.withReason,
    userId: world.user,
    toStatus: 'blocked',
    actorKind: 'agent',
    actorSessionId: sentChild,
  });
  await Session.update({ sentForTaskId: world.withReason }, { where: { id: workingChild } });
});

afterAll(async () => {
  await h.stop();
});

describe('GET /sessions/:id/checklist', () => {
  test('High: lists what the session handed down, from either end of a hand-off, once each', async () => {
    const expected = [
      world.filedByPredecessor,
      world.sentToChild,
      world.acceptedByChild,
      world.filedAndSentToChild,
      world.withOwnSteps,
      world.withReason,
    ].sort((a, b) => a - b);
    for (const session of [world.successor, world.predecessor]) {
      const response = await h.api(world.user, 'GET', `/api/v1/sessions/${session}/checklist`);
      expect(response.status).toBe(200);
      const { items } = v.parse(SessionChecklistSchema, response.json);
      expect(items.map((item) => item.id)).toEqual(expected);
    }
    const stranger = await h.api(world.user, 'GET', `/api/v1/sessions/${world.stranger}/checklist`);
    expect(v.parse(SessionChecklistSchema, stranger.json).items.map((item) => item.id)).toEqual([
      world.filedByStranger,
    ]);
  });

  test('High: another user cannot read the checklist, and answers like a missing session', async () => {
    const response = await h.api(
      world.otherUser,
      'GET',
      `/api/v1/sessions/${world.successor}/checklist`,
    );
    expect(response.status).toBe(404);
    const missing = await h.api(
      world.otherUser,
      'GET',
      `/api/v1/sessions/${crypto.randomUUID()}/checklist`,
    );
    expect(missing.status).toBe(404);
  });

  test('Medium: a working card stands on its session’s TodoWrite list, else its own steps; a blocked one on its reason', async () => {
    const response = await h.api(
      world.user,
      'GET',
      `/api/v1/sessions/${world.successor}/checklist`,
    );
    const { items } = v.parse(SessionChecklistSchema, response.json);
    const line = (id: number) => items.find((item) => item.id === id)?.line;
    expect(line(world.acceptedByChild)).toMatchObject({
      text: 'Building the tray',
      progress: { done: 1, total: 3 },
    });
    expect(line(world.withOwnSteps)).toMatchObject({
      text: 'Second step',
      progress: { done: 1, total: 2 },
    });
    expect(line(world.withReason)).toMatchObject({ text: 'Approve the merge', progress: null });
    expect(line(world.sentToChild)).toBeNull();
  });
});

describe('lineOfTodoWriteEntry', () => {
  const now = new Date('2026-12-09T12:00:00Z');

  test('High: the newest call in an entry wins, an empty or malformed list is no line', () => {
    const twoCalls = {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'TodoWrite',
            input: { todos: [{ content: 'Old', status: 'pending', activeForm: 'Olding' }] },
          },
          {
            type: 'tool_use',
            name: 'TodoWrite',
            input: { todos: [{ content: 'New', status: 'pending', activeForm: 'Newing' }] },
          },
        ],
      },
    };
    expect(lineOfTodoWriteEntry(twoCalls, now)?.text).toBe('New');
    expect(lineOfTodoWriteEntry(todoWriteEntry([]), now)).toBeNull();
    expect(
      lineOfTodoWriteEntry(
        {
          type: 'assistant',
          message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos: 'nope' } }] },
        },
        now,
      ),
    ).toBeNull();
    expect(
      lineOfTodoWriteEntry(
        { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } },
        now,
      ),
    ).toBeNull();
  });
});
