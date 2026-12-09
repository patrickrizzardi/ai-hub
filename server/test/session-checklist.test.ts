import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { SessionChecklistSchema } from '../../shared/validation/SessionChecklist';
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
  blockedOnLead: 0,
  blockedByTheLead: 0,
  reBlocked: 0,
};

beforeAll(async () => {
  h = await startHarness();
  const { default: Session } = await import('../database/models/Session');
  const { default: Task } = await import('../database/models/Task');
  const { default: TaskEvent } = await import('../database/models/TaskEvent');
  const { default: TaskTodo } = await import('../database/models/TaskTodo');
  const { default: Agent } = await import('../database/models/Agent');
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
  await TaskTodo.bulkCreate([
    {
      taskId: world.acceptedByChild,
      userId: world.user,
      text: 'Read the card',
      done: true,
      position: 0,
    },
    {
      taskId: world.acceptedByChild,
      userId: world.user,
      text: 'Build the tray',
      done: false,
      position: 1,
    },
    {
      taskId: world.acceptedByChild,
      userId: world.user,
      text: 'Run the tests',
      done: false,
      position: 2,
    },
  ]);

  world.withOwnSteps = await card('Working, no steps', {
    status: 'inProgress',
    acceptedSessionId: sentChild,
  });
  await TaskEvent.create({
    taskId: world.withOwnSteps,
    userId: world.user,
    toStatus: 'inProgress',
    actorKind: 'agent',
    note: 'Starting with the endpoint',
  });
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
  const lead = await Agent.create({
    userId: world.user,
    name: 'Director of Engineering',
    definition: 'lead',
    defaultModel: 'haiku',
    defaultEffort: 'low',
  });
  const grandLead = await Agent.create({
    userId: world.user,
    name: 'Chief of Staff',
    definition: 'grand lead',
    defaultModel: 'haiku',
    defaultEffort: 'low',
  });
  const worker = await Agent.create({
    userId: world.user,
    name: 'Frontend Engineer',
    definition: 'worker',
    defaultModel: 'haiku',
    defaultEffort: 'low',
  });
  const grandLeadSession = await session({ agentId: grandLead.id });
  await Session.update(
    { agentId: lead.id, parentSessionId: grandLeadSession },
    { where: { id: world.successor } },
  );
  const blockedBy = async (
    taskId: number,
    actorSessionId: string,
    actorAgentId: number,
    at: Date = new Date(),
  ): Promise<void> => {
    await TaskEvent.create({
      taskId,
      userId: world.user,
      toStatus: 'blocked',
      actorKind: 'agent',
      actorSessionId,
      actorAgentId,
      blockedBy: 'lead',
      at,
    });
  };
  world.blockedOnLead = await card('Blocked on the lead', {
    status: 'blocked',
    blockedBy: 'lead',
    blockedReason: 'Tray height at 400 px',
    assignedAgentId: worker.id,
  });
  const blockingChild = await session({
    parentSessionId: world.successor,
    sentForTaskId: world.blockedOnLead,
    agentId: worker.id,
  });
  await blockedBy(world.blockedOnLead, blockingChild, worker.id);
  world.blockedByTheLead = await card('Blocked by its lead', {
    status: 'blocked',
    blockedBy: 'lead',
    blockedReason: 'Needs a decision',
    assignedAgentId: worker.id,
  });
  await session({ parentSessionId: world.successor, sentForTaskId: world.blockedByTheLead });
  await blockedBy(world.blockedByTheLead, world.successor, lead.id);
  world.reBlocked = await card('Blocked, unblocked, blocked again', {
    status: 'blocked',
    blockedBy: 'lead',
    blockedReason: 'Again',
    assignedAgentId: worker.id,
  });
  const firstBlocker = await session({ parentSessionId: grandLeadSession, agentId: worker.id });
  const secondBlocker = await session({
    parentSessionId: world.successor,
    sentForTaskId: world.reBlocked,
    agentId: worker.id,
  });
  await blockedBy(world.reBlocked, firstBlocker, worker.id, new Date(Date.now() + 3_600_000));
  await TaskEvent.create({
    taskId: world.reBlocked,
    userId: world.user,
    fromStatus: 'blocked',
    toStatus: 'inProgress',
    actorKind: 'agent',
  });
  await blockedBy(world.reBlocked, secondBlocker, worker.id);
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
      world.blockedOnLead,
      world.blockedByTheLead,
      world.reBlocked,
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

  test('Medium: a working card stands on its own steps, else its latest note; a blocked one on its reason', async () => {
    const response = await h.api(
      world.user,
      'GET',
      `/api/v1/sessions/${world.successor}/checklist`,
    );
    const { items } = v.parse(SessionChecklistSchema, response.json);
    const line = (id: number) => items.find((item) => item.id === id)?.line;
    expect(line(world.acceptedByChild)).toMatchObject({
      text: 'Build the tray',
      progress: { done: 1, total: 3 },
    });
    expect(line(world.withOwnSteps)).toMatchObject({
      text: 'Starting with the endpoint',
      progress: null,
    });
    expect(line(world.withReason)).toMatchObject({ text: 'Approve the merge', progress: null });
    expect(line(world.sentToChild)).toBeNull();
  });

  test('Medium: a blocked card names the lead of the worker that blocked it, never the lead’s own lead, and the latest block by id wins', async () => {
    const response = await h.api(
      world.user,
      'GET',
      `/api/v1/sessions/${world.successor}/checklist`,
    );
    const { items } = v.parse(SessionChecklistSchema, response.json);
    const blockedOn = (id: number) => items.find((item) => item.id === id)?.blockedOnName;
    expect(blockedOn(world.blockedOnLead)).toBe('Director of Engineering');
    expect(blockedOn(world.withReason)).toBeNull();
    expect(blockedOn(world.blockedByTheLead)).toBeNull();
    expect(blockedOn(world.reBlocked)).toBe('Director of Engineering');
  });
});
