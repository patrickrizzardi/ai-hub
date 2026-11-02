import { afterAll, beforeAll, expect, test } from 'bun:test';
import * as v from 'valibot';
import {
  BoardPlanPageViewSchema,
  BoardViewSchema,
  TaskEventViewSchema,
  TaskTodoViewSchema,
  TaskViewSchema,
} from '../../shared/validation/Board';
import { ErrorResponseSchema } from '../../shared/validation/ErrorResponse';
import { RowUpdatedMessageSchema } from '../../shared/validation/RowUpdated';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The task board's endpoints through the real HTTP layer and a real database (transport/http/
 * board.ts, modules/board/). Medium tier: one flow per endpoint group, answers checked against the
 * shared schemas. The move engine's edges are in board-moves.test.ts. Run with the compose stack up:
 * see harness.ts. The setup hooks carry the timeouts every harness file's do (see board-moves.test.ts).
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
}, 120_000);

afterAll(async () => {
  await h.stop();
}, 60_000);

const api = '/api/v1';

// Bug caught: the board answering a task without dependsOn or its agent's name, the project
// filter mixing projects, or `none` returning cards that have a project.
test('GET /board reads the global board, one project, and the cards with no project', async () => {
  const user = await h.newUser();
  const { Project } = { Project: (await import('../database/models/Project')).default };
  const { default: Agent } = await import('../database/models/Agent');
  const project = await Project.create({ userId: user, name: 'p', workspacePath: '/w' });
  const agent = await Agent.create({
    userId: user,
    name: 'Coder',
    definition: '',
    defaultModel: 'haiku',
    defaultEffort: 'low',
    tools: [],
  });
  const dependency = (await h.api(user, 'POST', `${api}/tasks`, { title: 'first' })).json;
  const inProject = await h.api(user, 'POST', `${api}/tasks`, {
    title: 'second',
    projectId: project.id,
    assignedAgentId: agent.id,
    dependsOn: [dependency.id],
  });
  expect(inProject.status).toBe(200);
  await h.api(user, 'POST', `${api}/tasks/${dependency.id}/todos`, { text: 'step' });
  await h.api(user, 'POST', `${api}/plans`, { title: 'plan', projectId: project.id });

  const global = await h.api(user, 'GET', `${api}/board`);
  const parsed = v.parse(BoardViewSchema, global.json);
  expect(parsed.tasks.map((task) => task.title)).toEqual(['first', 'second']);
  expect(parsed.tasks[1]).toMatchObject({
    dependsOn: [dependency.id],
    assignedAgent: { id: agent.id, name: 'Coder' },
  });
  expect(parsed.todos).toHaveLength(1);

  const one = v.parse(
    BoardViewSchema,
    (await h.api(user, 'GET', `${api}/board?project=${project.id}`)).json,
  );
  expect(one.tasks.map((task) => task.title)).toEqual(['second']);
  expect(one.plans).toHaveLength(1);
  const none = v.parse(
    BoardViewSchema,
    (await h.api(user, 'GET', `${api}/board?project=none`)).json,
  );
  expect(none.tasks.map((task) => task.title)).toEqual(['first']);
  expect(none.plans).toEqual([]);
  expect((await h.api(user, 'GET', `${api}/board?project=abc`)).status).toBe(400);

  // Bug caught: /board/waiting listing a card blocked on a lead, another user's card, or
  // answering oldest first.
  const block = async (owner: number, title: string, blockedBy: 'lead' | 'patrick') => {
    const card = (await h.api(owner, 'POST', `${api}/tasks`, { title })).json;
    return h.api(owner, 'POST', `${api}/tasks/${card.id}/move`, {
      version: card.version,
      to: 'blocked',
      reason: 'needs a call',
      blockedBy,
    });
  };
  const stranger = await h.newUser();
  await block(user, 'older ask', 'patrick');
  await block(user, 'lead ask', 'lead');
  await block(stranger, 'not mine', 'patrick');
  await block(user, 'newer ask', 'patrick');
  const waiting = await h.api(user, 'GET', `${api}/board/waiting`);
  expect(waiting.status).toBe(200);
  expect(v.parse(v.array(TaskViewSchema), waiting.json).map((task) => task.title)).toEqual([
    'newer ask',
    'older ask',
  ]);
});

// Bug caught: a PATCH that ignores or skips the version check, a 409 body missing `current` or
// carrying a stale row, a PATCH answering with less than the whole card, a create that writes no
// history line, a trigger accepted on a card that is not parked.
test('POST /tasks, PATCH /tasks/:id and the history', async () => {
  const user = await h.newUser();
  const created = await h.api(user, 'POST', `${api}/tasks`, { title: 'write it', links: ['a.md'] });
  const task = v.parse(TaskViewSchema, created.json);
  expect(task).toMatchObject({ status: 'backlog', version: 1, links: ['a.md'], dependsOn: [] });

  const saved = await h.api(user, 'PATCH', `${api}/tasks/${task.id}`, {
    version: 1,
    notes: '# notes',
    exitTest: 'it runs',
  });
  expect(v.parse(TaskViewSchema, saved.json)).toMatchObject({ notes: '# notes', version: 2 });

  const stale = await h.api(user, 'PATCH', `${api}/tasks/${task.id}`, {
    version: 1,
    title: 'late',
  });
  expect(stale.status).toBe(409);
  const body = v.parse(ErrorResponseSchema, stale.json);
  expect(body.current).toMatchObject({ id: task.id, title: 'write it', version: 2 });

  const notParked = await h.api(user, 'PATCH', `${api}/tasks/${task.id}`, {
    version: 2,
    trigger: { kind: 'text', text: 'someday' },
  });
  expect(notParked.status).toBe(400);
  expect((await h.api(user, 'PATCH', `${api}/tasks/${task.id}`, { version: 2 })).status).toBe(400);

  const history = v.parse(
    v.array(TaskEventViewSchema),
    (await h.api(user, 'GET', `${api}/tasks/${task.id}/history`)).json,
  );
  expect(history).toMatchObject([{ fromStatus: null, toStatus: 'backlog', actorKind: 'owner' }]);
});

// Bug caught: a move not answering with the card, a move's side effects (a fired trigger) not
// reaching the owner's socket, or a refused move answering anything but 409 with the card.
test('POST /tasks/:id/move answers the card and tells the socket about every card it changed', async () => {
  const user = await h.newUser();
  const waited = (await h.api(user, 'POST', `${api}/tasks`, { title: 'waited on' })).json;
  const parked = (
    await h.api(
      user,
      'POST',
      `${api}/tasks/${(await h.api(user, 'POST', `${api}/tasks`, { title: 'parked' })).json.id}/move`,
      {
        version: 1,
        to: 'parked',
      },
    )
  ).json;
  await h.api(user, 'PATCH', `${api}/tasks/${parked.id}`, {
    version: parked.version,
    trigger: { kind: 'cardDone', taskId: waited.id },
  });

  const socket = h.connect(user);
  await socket.opened;
  const moved = await h.api(user, 'POST', `${api}/tasks/${waited.id}/move`, {
    version: waited.version,
    to: 'done',
    reason: 'shipped',
  });
  expect(moved.status).toBe(200);
  expect(v.parse(TaskViewSchema, moved.json)).toMatchObject({ status: 'done', version: 2 });
  const frames = [
    await socket.next((m) => m.kind === 'task' && m.row.id === waited.id),
    await socket.next((m) => m.kind === 'task' && m.row.id === parked.id),
  ];
  for (const frame of frames) v.parse(RowUpdatedMessageSchema, frame);
  expect(frames[1].row).toMatchObject({ status: 'backlog' });
  await socket.close();

  const again = await h.api(user, 'POST', `${api}/tasks/${waited.id}/move`, {
    version: 2,
    to: 'done',
  });
  expect(again.status).toBe(409);
  expect(again.json.current).toMatchObject({ id: waited.id, status: 'done' });
  const noReason = await h.api(user, 'POST', `${api}/tasks/${waited.id}/move`, {
    version: 2,
    to: 'blocked',
  });
  expect(noReason.status).toBe(400);
});

// Bug caught: a todo write bumping its card's version (an agent ticking a step would make the
// owner's open edit stale), a todo appended out of order, or the delete not answering { id, taskId }.
test('todos are added, changed and deleted without touching the card version', async () => {
  const user = await h.newUser();
  const task = (await h.api(user, 'POST', `${api}/tasks`, { title: 'card' })).json;
  const socket = h.connect(user);
  await socket.opened;
  const first = await h.api(user, 'POST', `${api}/tasks/${task.id}/todos`, { text: 'one' });
  const second = await h.api(user, 'POST', `${api}/tasks/${task.id}/todos`, { text: 'two' });
  expect([first.json.position, second.json.position]).toEqual([0, 1]);
  v.parse(TaskTodoViewSchema, first.json);
  const ticked = await h.api(user, 'PATCH', `${api}/todos/${first.json.id}`, { done: true });
  expect(ticked.json).toMatchObject({ id: first.json.id, done: true, text: 'one' });
  await socket.next((m) => m.kind === 'taskTodo' && m.row.done === true);
  const removed = await h.api(user, 'DELETE', `${api}/todos/${second.json.id}`);
  expect(removed.json).toEqual({ id: second.json.id, taskId: task.id });
  await socket.next((m) => m.kind === 'taskTodoRemoved' && m.row.id === second.json.id);
  await socket.close();
  const board = (await h.api(user, 'GET', `${api}/board`)).json;
  expect(board.tasks[0].version).toBe(1);
  expect(board.todos).toHaveLength(1);
});

// Bug caught: a plan edit ignoring the version, a 409 without the current plan, or a plan write
// not published.
test('plans are created and edited with a version, and the socket hears them', async () => {
  const user = await h.newUser();
  const socket = h.connect(user);
  await socket.opened;
  const created = await h.api(user, 'POST', `${api}/plans`, { title: 'Ship the board' });
  const plan = v.parse(BoardPlanPageViewSchema, created.json);
  expect(plan).toMatchObject({ status: 'backlog', version: 1, projectId: null, body: '' });
  const edited = await h.api(user, 'PATCH', `${api}/plans/${plan.id}`, {
    version: 1,
    status: 'inProgress',
    body: '# Ship\n\n- the board',
  });
  expect(edited.json).toMatchObject({
    status: 'inProgress',
    version: 2,
    body: '# Ship\n\n- the board',
  });
  const frame = await socket.next((m) => m.kind === 'boardPlan' && m.row.version === 2);
  expect(frame.row).not.toHaveProperty('body');
  await socket.close();
  // the page carries the body; the board list and another user's lookup do not
  const page = await h.api(user, 'GET', `${api}/plans/${plan.id}`);
  expect(v.parse(BoardPlanPageViewSchema, page.json).body).toBe('# Ship\n\n- the board');
  const listed = await h.api(user, 'GET', `${api}/board`);
  expect(listed.json.plans[0]).not.toHaveProperty('body');
  const stranger = await h.newUser();
  expect((await h.api(stranger, 'GET', `${api}/plans/${plan.id}`)).status).toBe(404);
  const stale = await h.api(user, 'PATCH', `${api}/plans/${plan.id}`, { version: 1, title: 'x' });
  expect(stale.status).toBe(409);
  expect(stale.json.current).toMatchObject({ id: plan.id, version: 2 });
});

// Bug caught: grants kept from an earlier PUT, a grant naming another user's agent accepted, or
// the same grant listed twice failing with a database error instead of a 400.
test('PUT /board/grants replaces the list', async () => {
  const user = await h.newUser();
  const stranger = await h.newUser();
  const { default: Agent } = await import('../database/models/Agent');
  const make = async (userId: number, name: string): Promise<number> =>
    (
      await Agent.create({
        userId,
        name,
        definition: '',
        defaultModel: 'haiku',
        defaultEffort: 'low',
        tools: [],
      })
    ).id;
  const mine = await make(user, 'Triage');
  const theirs = await make(stranger, 'Theirs');
  expect((await h.api(user, 'GET', `${api}/board/grants`)).json).toEqual([]);
  const put = await h.api(user, 'PUT', `${api}/board/grants`, [
    { agentId: mine, status: 'backlog' },
    { agentId: mine, status: 'parked' },
  ]);
  expect(put.status).toBe(200);
  expect(put.json).toEqual([
    { agentId: mine, status: 'backlog' },
    { agentId: mine, status: 'parked' },
  ]);
  const replaced = await h.api(user, 'PUT', `${api}/board/grants`, [
    { agentId: mine, status: 'inReview' },
  ]);
  expect(replaced.json).toEqual([{ agentId: mine, status: 'inReview' }]);
  expect(
    (await h.api(user, 'PUT', `${api}/board/grants`, [{ agentId: theirs, status: 'backlog' }]))
      .status,
  ).toBe(400);
  expect(
    (
      await h.api(user, 'PUT', `${api}/board/grants`, [
        { agentId: mine, status: 'backlog' },
        { agentId: mine, status: 'backlog' },
      ])
    ).status,
  ).toBe(400);
  expect((await h.api(user, 'GET', `${api}/board/grants`)).json).toEqual([
    { agentId: mine, status: 'inReview' },
  ]);
});

// Bug caught: one user reading or changing another's card, todo or plan (IDOR), or an answer that
// distinguishes "not yours" from "missing".
test("another user's card, todo and plan answer 404 on every route", async () => {
  const owner = await h.newUser();
  const stranger = await h.newUser();
  const task = (await h.api(owner, 'POST', `${api}/tasks`, { title: 'mine' })).json;
  const todo = (await h.api(owner, 'POST', `${api}/tasks/${task.id}/todos`, { text: 't' })).json;
  const plan = (await h.api(owner, 'POST', `${api}/plans`, { title: 'p' })).json;
  const attempts = await Promise.all([
    h.api(stranger, 'GET', `${api}/tasks/${task.id}/history`),
    h.api(stranger, 'PATCH', `${api}/tasks/${task.id}`, { version: 1, title: 'x' }),
    h.api(stranger, 'POST', `${api}/tasks/${task.id}/move`, { version: 1, to: 'queued' }),
    h.api(stranger, 'POST', `${api}/tasks/${task.id}/todos`, { text: 'x' }),
    h.api(stranger, 'PATCH', `${api}/todos/${todo.id}`, { done: true }),
    h.api(stranger, 'DELETE', `${api}/todos/${todo.id}`),
    h.api(stranger, 'PATCH', `${api}/plans/${plan.id}`, { version: 1, title: 'x' }),
  ]);
  expect(attempts.map((response) => response.status)).toEqual([404, 404, 404, 404, 404, 404, 404]);
  const theirBoard = (await h.api(stranger, 'GET', `${api}/board`)).json;
  expect(theirBoard).toEqual({ plans: [], tasks: [], todos: [] });
  const named = await h.api(stranger, 'POST', `${api}/tasks`, { title: 'x', dependsOn: [task.id] });
  expect(named.status).toBe(400);
});
