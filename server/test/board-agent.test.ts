import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RowUpdatedMessage } from '../../shared/validation/RowUpdated';
import type { TaskStatus, TaskView } from '../../shared/validation/Board';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * What an agent may do to the board (modules/board/permission.ts, visibility.ts, moves.ts,
 * tasks.ts), called through the module over the real migrations and a real database. High tier
 * (authorization: a wrong rule lets an agent move, read or rewrite a card it has no business with),
 * so the edges are tables and each case is a named row; the mechanism is tested here once, and the
 * tool layer that calls it is one flow in board-tools.test.ts. Seven contracts, each a test or a
 * table of named rows: the moves, accept, an assignee's unblock, who may edit, the notes version,
 * visibility, and the cross-user negative. Run with the compose stack up: see harness.ts. The setup hook carries
 * the timeout every harness file's does; running-checks.md says those wait on Patrick's review.
 */

type Moves = typeof import('../modules/board/moves');
type Tasks = typeof import('../modules/board/tasks');
type Reads = typeof import('../modules/board/agentReads');
type Errors = typeof import('../modules/board/errors');

let h: Harness;
let moves: Moves;
let tasks: Tasks;
let reads: Reads;
let BoardError: Errors['BoardError'];
let Agent: typeof import('../database/models/Agent').default;
let published: Array<RowUpdatedMessage> = [];

interface Seated {
  id: number;
  session: string;
}

interface World {
  user: number;
  worker: Seated;
  // a second session of the worker, for the accept race
  worker2: string;
  lead: Seated;
  // a lead whose line goes to somebody else
  otherLead: Seated;
  stranger: Seated;
  // holds a grant on backlog
  triage: Seated;
  // holds a grant on needsReview
  reviewer: Seated;
  // hold a grant on queued and on blocked
  queuedGrant: Seated;
  blockedGrant: Seated;
}

let w: World;

const actorOf = (agent: Seated, session = agent.session) =>
  ({ kind: 'agent', agentId: agent.id, sessionId: session }) as const;

const owner = { kind: 'owner' } as const;

beforeAll(async () => {
  h = await startHarness();
  moves = await import('../modules/board/moves');
  tasks = await import('../modules/board/tasks');
  reads = await import('../modules/board/agentReads');
  ({ BoardError } = await import('../modules/board/errors'));
  ({ default: Agent } = await import('../database/models/Agent'));
  const { replaceGrants } = await import('../modules/board/grants');
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  setRowUpdatePublisher((_user, message) => {
    if (message.type === 'rowUpdated') published.push(message);
  });
  const { default: Session } = await import('../database/models/Session');
  const user = await h.newUser();
  const accountId = await h.newAccount(user);
  const agent = async (name: string): Promise<Seated> => {
    const row = await Agent.create({
      userId: user,
      name,
      definition: name,
      defaultModel: 'haiku',
      defaultEffort: 'low',
    });
    const session = crypto.randomUUID();
    await Session.create({ id: session, accountId, userId: user, agentId: row.id });
    return { id: row.id, session };
  };
  const [worker, lead, otherLead, stranger, triage, reviewer, queuedGrant, blockedGrant] =
    await Promise.all([
      agent('Worker'),
      agent('Lead'),
      agent('OtherLead'),
      agent('Stranger'),
      agent('Triage'),
      agent('Reviewer'),
      agent('QueuedGrant'),
      agent('BlockedGrant'),
    ]);
  const worker2 = crypto.randomUUID();
  await Session.create({ id: worker2, accountId, userId: user, agentId: worker.id });
  const seat = async (agentId: number): Promise<number> =>
    (await h.api(user, 'POST', '/api/v1/org/seats', { agentId })).json.id as number;
  const [workerSeat, leadSeat, otherLeadSeat, supportSeat] = await Promise.all([
    seat(worker.id),
    seat(lead.id),
    seat(otherLead.id),
    seat(stranger.id),
  ]);
  for (const [from, to] of [
    [leadSeat, workerSeat],
    [otherLeadSeat, supportSeat],
  ] as const) {
    await h.api(user, 'POST', '/api/v1/org/lines', {
      fromSeatId: from,
      toSeatId: to,
      kind: 'delegate',
    });
  }
  await replaceGrants(user, [
    { agentId: triage.id, status: 'backlog' },
    { agentId: reviewer.id, status: 'needsReview' },
    { agentId: queuedGrant.id, status: 'queued' },
    { agentId: blockedGrant.id, status: 'blocked' },
  ]);
  w = {
    user,
    worker,
    worker2,
    lead,
    otherLead,
    stranger,
    triage,
    reviewer,
    queuedGrant,
    blockedGrant,
  };
}, 120_000);

afterAll(async () => {
  await h.stop();
}, 60_000);

// A card of the world's user in `status`, assigned to `assignee`, put there by the owner.
const cardAt = async (
  status: TaskStatus,
  assignee: Seated | null = w.worker,
  extra: Partial<Parameters<Tasks['createTask']>[2]> = {},
): Promise<TaskView> => {
  const made = await tasks.createTask(w.user, owner, {
    title: 'card',
    ...(assignee === null ? {} : { assignedAgentId: assignee.id }),
    ...extra,
  });
  if (status === 'backlog') return made;
  return moves.moveTask(w.user, owner, made.id, {
    to: status,
    ...(status === 'blocked' ? { reason: 'waiting' } : {}),
  });
};

const attempt = async (promise: Promise<unknown>): Promise<'allowed' | 'refused' | 'notFound'> => {
  try {
    await promise;
    return 'allowed';
  } catch (error) {
    if (error instanceof BoardError && error.kind === 'conflict') return 'refused';
    if (error instanceof BoardError && error.kind === 'notFound') return 'notFound';
    throw error;
  }
};

const moveBy = async (agent: Seated, card: TaskView, to: TaskStatus) =>
  moves.moveTask(w.user, actorOf(agent), card.id, {
    to,
    ...(to === 'blocked' ? { reason: 'stuck' } : {}),
  });

const statusOf = async (id: number): Promise<TaskStatus> => {
  const { default: Task } = await import('../database/models/Task');
  const row = await Task.findByPk(id);
  if (row === null) throw new Error('no card');
  return row.status;
};

describe('an agent moving a card', () => {
  type Who = keyof Pick<
    World,
    | 'worker'
    | 'lead'
    | 'otherLead'
    | 'stranger'
    | 'triage'
    | 'reviewer'
    | 'queuedGrant'
    | 'blockedGrant'
  >;
  // Bug caught: a rule that lets an agent move a card it has no claim on (a lead of someone else's
  // report, a stranger, a grant on a neighbouring status), or refuses one it should (the
  // assignee's finishing moves, a lead's any-to-any, a grant's move out), or lets queued to
  // inProgress through move_task, which would start work without accept's checks, or any agent
  // releasing a card blocked on Patrick (the assignee that blocked it, or its lead).
  test.each<
    [
      string,
      Who,
      TaskStatus,
      TaskStatus,
      boolean,
      'refused' | 'allowed' | 'notFound',
      // the card was blocked by its assignee, waiting on Patrick
      'onPatrick'?,
    ]
  >([
    [
      'assignee finishes: inProgress to needsReview',
      'worker',
      'inProgress',
      'needsReview',
      true,
      'allowed',
    ],
    ['assignee blocks itself', 'worker', 'inProgress', 'blocked', true, 'allowed'],
    ['assignee marks done', 'worker', 'inProgress', 'done', true, 'allowed'],
    ['assignee cannot go back to queued', 'worker', 'inProgress', 'queued', true, 'refused'],
    ['assignee cannot skip review', 'worker', 'needsReview', 'done', true, 'refused'],
    [
      'assignee cannot start a queued card by move',
      'worker',
      'queued',
      'inProgress',
      true,
      'refused',
    ],
    ['assignee cannot leave the backlog', 'worker', 'backlog', 'queued', true, 'refused'],
    ['lead moves anywhere: inProgress to queued', 'lead', 'inProgress', 'queued', true, 'allowed'],
    ['lead moves anywhere: backlog to done', 'lead', 'backlog', 'done', true, 'allowed'],
    ['lead cannot start a queued card either', 'lead', 'queued', 'inProgress', true, 'refused'],
    ['a lead of other agents has no claim', 'otherLead', 'inProgress', 'done', true, 'notFound'],
    ['lead of nobody on an unassigned card', 'lead', 'backlog', 'queued', false, 'notFound'],
    ['stranger has no claim', 'stranger', 'inProgress', 'done', true, 'notFound'],
    ['grant: backlog to queued', 'triage', 'backlog', 'queued', true, 'allowed'],
    ['grant: backlog to cancelled', 'triage', 'backlog', 'cancelled', true, 'allowed'],
    ['grant does not reach queued', 'triage', 'queued', 'cancelled', true, 'notFound'],
    ['grant: needsReview to inReview', 'reviewer', 'needsReview', 'inReview', true, 'allowed'],
    [
      'grant on needsReview does not reach inReview',
      'reviewer',
      'inReview',
      'done',
      true,
      'notFound',
    ],
    [
      'on Patrick: the assignee cannot unblock it',
      'worker',
      'blocked',
      'inProgress',
      true,
      'refused',
      'onPatrick',
    ],
    [
      'on Patrick: the lead cannot move it',
      'lead',
      'blocked',
      'queued',
      true,
      'refused',
      'onPatrick',
    ],
    [
      'start is accept only: a grant holder on queued cannot start a card',
      'queuedGrant',
      'queued',
      'inProgress',
      true,
      'refused',
    ],
    [
      'on Patrick: a grant holder on blocked cannot release it',
      'blockedGrant',
      'blocked',
      'queued',
      true,
      'refused',
      'onPatrick',
    ],
    // a rest parameter: with one more named parameter than the shorter rows, bun takes it for done
  ])('%s', async (...[_name, who, from, to, assigned, expected, onPatrick]) => {
    const card =
      onPatrick === undefined
        ? await cardAt(from, assigned ? w.worker : null)
        : await moves.moveTask(w.user, actorOf(w.worker), (await cardAt('inProgress')).id, {
            to: 'blocked',
            reason: 'needs a call',
            blockedBy: 'patrick',
          });
    const agent = w[who];
    expect(await attempt(moveBy(agent, card, to))).toBe(expected);
    expect(await statusOf(card.id)).toBe(expected === 'allowed' ? to : from);
  });
});

describe('a card waiting on Patrick', () => {
  // Bug caught: a grant on blocked letting its holder release a blockedBy patrick card, which only
  // the owner moves.
  test('the owner releases it where a grant holder on blocked cannot', async () => {
    const blocked = await moves.moveTask(
      w.user,
      actorOf(w.worker),
      (await cardAt('inProgress')).id,
      {
        to: 'blocked',
        reason: 'needs a call',
        blockedBy: 'patrick',
      },
    );
    expect(await attempt(moveBy(w.blockedGrant, blocked, 'queued'))).toBe('refused');
    const released = await moves.moveTask(w.user, owner, blocked.id, { to: 'queued' });
    expect(released.status).toBe('queued');
  });
});

describe('the dependency gate for an agent', () => {
  // Bug caught: a lead moving a card into inProgress while its dependency is short, round the
  // accept the gate used to guard.
  test('a lead cannot move a card into inProgress while a dependency is short', async () => {
    const dependency = await cardAt('backlog');
    const card = await cardAt('backlog', w.worker, { dependsOn: [dependency.id] });
    expect(await attempt(moveBy(w.lead, card, 'inProgress'))).toBe('refused');
    expect(await statusOf(card.id)).toBe('backlog');
    await moves.moveTask(w.user, owner, dependency.id, { to: 'done' });
    expect(await attempt(moveBy(w.lead, card, 'inProgress'))).toBe('allowed');
  });
});

describe('accept', () => {
  // Bug caught: two sessions of one agent both taking a card, a card started while a dependency is
  // short of the gate or by an agent it is not assigned to, the accepting session not recorded, or
  // still recorded after the card leaves inProgress (the database check would also refuse that).
  test('accepts atomically, records the session and clears it when the card leaves inProgress', async () => {
    const dependency = await cardAt('inReview');
    const card = await cardAt('queued', w.worker, { dependsOn: [dependency.id] });
    expect(await attempt(moves.acceptTask(w.user, actorOf(w.worker), card.id))).toBe('refused');
    await moves.moveTask(w.user, owner, dependency.id, { to: 'done' });
    expect(await attempt(moves.acceptTask(w.user, actorOf(w.stranger), card.id))).toBe('notFound');
    expect(await attempt(moves.acceptTask(w.user, actorOf(w.lead), card.id))).toBe('refused');
    const results = await Promise.allSettled([
      moves.acceptTask(w.user, actorOf(w.worker), card.id),
      moves.acceptTask(w.user, actorOf(w.worker, w.worker2), card.id),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const winner = results.find((result) => result.status === 'fulfilled');
    const accepted = winner?.status === 'fulfilled' ? winner.value : undefined;
    expect(accepted?.status).toBe('inProgress');
    expect([w.worker.session, w.worker2]).toContain(accepted?.acceptedSessionId ?? '');
    const done = await moveBy(w.worker, card, 'done');
    expect(done).toMatchObject({ status: 'done', acceptedSessionId: null });
  });

  // Bug caught: an assignee unblocking a card somebody else blocked (the lead, or the hub's
  // end-of-task gate), or an unblock that leaves no session on the card.
  test('an assignee unblocks only a card it blocked itself', async () => {
    const own = await cardAt('inProgress');
    await moveBy(w.worker, own, 'blocked');
    const back = await moveBy(w.worker, own, 'inProgress');
    expect(back).toMatchObject({ status: 'inProgress', acceptedSessionId: w.worker.session });
    const theirs = await cardAt('inProgress');
    await moves.moveTask(w.user, actorOf(w.lead), theirs.id, { to: 'blocked', reason: 'hold' });
    expect(await attempt(moveBy(w.worker, theirs, 'inProgress'))).toBe('refused');
    expect(await attempt(moveBy(w.lead, theirs, 'inProgress'))).toBe('allowed');
  });
});

type Who2 = 'worker' | 'lead' | 'stranger' | 'triage' | 'depends';

describe('an agent editing a card', () => {
  // Bug caught: an agent that merely sees a card (its dependency, an `all` scope) rewriting it, or
  // a role the contract names (assignee, lead, creator, grant holder) refused.
  test.each<[string, Who2, boolean]>([
    ['assignee', 'worker', true],
    ['lead', 'lead', true],
    ['creator', 'stranger', true],
    ['grant holder on its status', 'triage', true],
    ['an agent that only sees it as a dependency', 'depends', false],
  ])('edit by %s: %p', async (_name, who, allowed) => {
    const edited = await {
      worker: async () => cardAt('backlog'),
      lead: async () => cardAt('backlog'),
      stranger: async () => tasks.createTask(w.user, actorOf(w.stranger), { title: 'made' }),
      triage: async () => cardAt('backlog', null),
      depends: async () => cardAt('backlog', null),
    }[who]();
    const asker = who === 'depends' ? w.worker : w[who];
    // the worker's own card depends on it, so the worker sees it without any claim on it
    if (who === 'depends') await cardAt('backlog', w.worker, { dependsOn: [edited.id] });
    const result = await attempt(
      tasks.updateTaskAsAgent(w.user, actorOf(asker), edited.id, {
        fields: { exitTest: 'proof' },
        todos: {},
      }),
    );
    expect(result).toBe(allowed ? 'allowed' : 'refused');
  });

  // Bug caught: an agent's notes edit silently overwriting a newer owner edit, other fields
  // refused for want of a version, a checklist tick bumping the card's version (and so making the
  // owner's open edit stale), or an agent's write not published to the clients.
  test('notes need the version last read; other fields and the checklist do not; every write is published', async () => {
    const card = await cardAt('inProgress');
    const actor = actorOf(w.worker);
    const missing = tasks.updateTaskAsAgent(w.user, actor, card.id, {
      fields: { notes: 'mine' },
      todos: {},
    });
    await expect(missing).rejects.toMatchObject({ kind: 'invalid' });
    const ownerEdit = await tasks.updateTask(w.user, card.id, {
      version: card.version,
      notes: 'owner notes',
    });
    const stale = tasks.updateTaskAsAgent(w.user, actor, card.id, {
      version: card.version,
      fields: { notes: 'agent notes' },
      todos: {},
    });
    await expect(stale).rejects.toMatchObject({
      kind: 'conflict',
      current: { version: ownerEdit.version, notes: 'owner notes' },
    });
    published = [];
    const plain = await tasks.updateTaskAsAgent(w.user, actor, card.id, {
      version: card.version,
      fields: { exitTest: 'it runs' },
      todos: { add: ['first', 'second'] },
    });
    expect(plain.task).toMatchObject({ exitTest: 'it runs', notes: 'owner notes' });
    expect(plain.task.version).toBe(ownerEdit.version + 1);
    const [first, second] = plain.todos;
    const ticked = await tasks.updateTaskAsAgent(w.user, actor, card.id, {
      fields: {},
      todos: { tick: [{ id: first?.id ?? 0, done: true }], order: [second?.id ?? 0] },
    });
    expect(ticked.task.version).toBe(plain.task.version);
    expect(ticked.todos.map((todo) => [todo.text, todo.done, todo.position])).toEqual([
      ['first', true, 1],
      ['second', false, 0],
    ]);
    const saved = await tasks.updateTaskAsAgent(w.user, actor, card.id, {
      version: plain.task.version,
      fields: { notes: 'agent notes' },
      todos: {},
    });
    expect(saved.task).toMatchObject({ notes: 'agent notes', version: plain.task.version + 1 });
    expect(published.filter((message) => message.kind === 'task')).toHaveLength(2);
    expect(published.filter((message) => message.kind === 'taskTodo').length).toBeGreaterThan(0);
    await expect(
      tasks.updateTaskAsAgent(w.user, actor, card.id, {
        fields: {},
        todos: { tick: [{ id: 999_999_999, done: true }] },
      }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });
});

describe('assigning and depending', () => {
  type Outcome = 'allowed' | 'refused' | 'notFound';
  // Bug caught: an agent taking a card by assigning it to itself (as creator or grant holder),
  // clearing its own card's dependencies to skip the gate, or naming a card it cannot see in
  // dependsOn to read it; a lead refused the assigning and depending the contract gives it. A card
  // the agent cannot see answers as a missing one, so a probe learns nothing.
  test.each<[string, () => Promise<Outcome>, Outcome]>([
    [
      'creator reassigns its card to itself',
      async () => {
        const made = await tasks.createTask(w.user, actorOf(w.stranger), { title: 'made' });
        return attempt(
          tasks.updateTaskAsAgent(w.user, actorOf(w.stranger), made.id, {
            fields: { assignedAgentId: w.stranger.id },
            todos: {},
          }),
        );
      },
      'refused',
    ],
    [
      'grant holder reassigns a backlog card to itself',
      async () => {
        const card = await cardAt('backlog', null);
        return attempt(
          tasks.updateTaskAsAgent(w.user, actorOf(w.triage), card.id, {
            fields: { assignedAgentId: w.triage.id },
            todos: {},
          }),
        );
      },
      'refused',
    ],
    [
      'assignee clears its own dependsOn',
      async () => {
        const dependency = await cardAt('inProgress', w.stranger);
        const card = await cardAt('backlog', w.worker, { dependsOn: [dependency.id] });
        return attempt(
          tasks.updateTaskAsAgent(w.user, actorOf(w.worker), card.id, {
            fields: { dependsOn: [] },
            todos: {},
          }),
        );
      },
      'refused',
    ],
    [
      'lead names an unseen card in dependsOn on update',
      async () => {
        const unseen = await cardAt('inProgress', w.stranger);
        const card = await cardAt('backlog', w.worker);
        return attempt(
          tasks.updateTaskAsAgent(w.user, actorOf(w.lead), card.id, {
            fields: { dependsOn: [unseen.id] },
            todos: {},
          }),
        );
      },
      'notFound',
    ],
    [
      'creator names an unseen card in dependsOn on create',
      async () => {
        const unseen = await cardAt('inProgress', w.stranger);
        return attempt(
          tasks.createTask(w.user, actorOf(w.lead), { title: 'new', dependsOn: [unseen.id] }),
        );
      },
      'notFound',
    ],
    [
      'lead assigns the unassigned card it created to its report',
      async () => {
        const made = await tasks.createTask(w.user, actorOf(w.lead), { title: 'made' });
        return attempt(
          tasks.updateTaskAsAgent(w.user, actorOf(w.lead), made.id, {
            fields: { assignedAgentId: w.worker.id },
            todos: {},
          }),
        );
      },
      'allowed',
    ],
    [
      'lead sets dependsOn on its report’s card to cards it sees',
      async () => {
        const seen = await cardAt('inReview', w.worker);
        const card = await cardAt('backlog', w.worker);
        return attempt(
          tasks.updateTaskAsAgent(w.user, actorOf(w.lead), card.id, {
            fields: { dependsOn: [seen.id] },
            todos: {},
          }),
        );
      },
      'allowed',
    ],
    [
      'lead creates a card for its report that depends on a card it sees',
      async () => {
        const seen = await cardAt('inReview', w.worker);
        return attempt(
          tasks.createTask(w.user, actorOf(w.lead), {
            title: 'new',
            assignedAgentId: w.worker.id,
            dependsOn: [seen.id],
          }),
        );
      },
      'allowed',
    ],
  ])('%s', async (_name, run, expected) => {
    expect(await run()).toBe(expected);
  });

  // Bug caught: create_task as a way round update_task's rule, assigning a card to an agent the
  // creator does not lead, itself included.
  test('an agent cannot create a card assigned outside its reach', async () => {
    for (const assignee of [w.stranger, w.worker]) {
      await expect(
        tasks.createTask(w.user, actorOf(w.stranger), {
          title: 'new',
          assignedAgentId: assignee.id,
        }),
      ).rejects.toMatchObject({ kind: 'invalid' });
    }
  });

  // Bug caught: the refusal for an unseen dependency differing from a missing one, so an agent
  // could tell which card ids exist.
  test('an unseen dependency answers as a missing one', async () => {
    const unseen = await cardAt('inProgress', w.stranger);
    const card = await cardAt('backlog', w.worker);
    const ask = async (id: number) =>
      tasks
        .updateTaskAsAgent(w.user, actorOf(w.lead), card.id, {
          fields: { dependsOn: [id] },
          todos: {},
        })
        .catch((error) => error);
    const hidden = await ask(unseen.id);
    const missing = await ask(999_999_999);
    expect(hidden).toMatchObject({ kind: 'notFound', message: missing.message });
  });
});

describe('what an agent sees', () => {
  // Bug caught: the reach scope leaking a card outside its own, its dependencies, its reports', its
  // grants' and its own creations, `all` hiding one, or a hidden card answering differently from a
  // missing one (which would let an agent probe the board).
  test('reach sees its own, `all` sees everything, a hidden card is a missing one', async () => {
    const dependency = await cardAt('inReview', w.stranger);
    const own = await cardAt('queued', w.worker, { dependsOn: [dependency.id] });
    const reports = await cardAt('inProgress', w.worker);
    const unrelated = await cardAt('inProgress', w.stranger);
    const made = await tasks.createTask(w.user, actorOf(w.lead), { title: 'lead made' });
    const idsOf = async (agent: Seated) =>
      (await reads.readBoardAs(w.user, agent.id, {})).tasks.map((task) => task.id);
    const workerSees = await idsOf(w.worker);
    expect(workerSees).toContain(own.id);
    expect(workerSees).toContain(dependency.id);
    expect(workerSees).not.toContain(unrelated.id);
    const leadSees = await idsOf(w.lead);
    expect(leadSees).toContain(reports.id);
    expect(leadSees).toContain(made.id);
    expect(leadSees).not.toContain(unrelated.id);
    const backlogged = await cardAt('backlog', w.stranger);
    expect(await idsOf(w.triage)).toContain(backlogged.id);
    await Agent.update({ boardScope: 'all' }, { where: { id: w.stranger.id } });
    expect(await idsOf(w.stranger)).toEqual(
      expect.arrayContaining([own.id, reports.id, unrelated.id]),
    );
    const hidden = await reads
      .readTaskAs(w.user, w.worker.id, unrelated.id)
      .catch((error) => error);
    const missing = await reads
      .readTaskAs(w.user, w.worker.id, 999_999_999)
      .catch((error) => error);
    expect(hidden).toBeInstanceOf(BoardError);
    expect(hidden).toMatchObject({ kind: 'notFound', message: missing.message });
    const detail = await reads.readTaskAs(w.user, w.worker.id, own.id);
    expect(detail.dependencies).toEqual([{ id: dependency.id, status: 'inReview', title: 'card' }]);
  });
});

describe('another user', () => {
  // Bug caught: an agent of user A reading, moving or editing a card of user B (an IDOR), even with
  // boardScope all.
  test("user A's agent cannot touch user B's card", async () => {
    const other = await h.newUser();
    const theirs = await tasks.createTask(other, owner, { title: 'theirs', status: 'queued' });
    await Agent.update({ boardScope: 'all' }, { where: { id: w.worker.id } });
    const actor = actorOf(w.worker);
    expect(await attempt(reads.readTaskAs(w.user, w.worker.id, theirs.id))).toBe('notFound');
    expect(await attempt(moves.moveTask(w.user, actor, theirs.id, { to: 'cancelled' }))).toBe(
      'notFound',
    );
    expect(
      await attempt(
        tasks.updateTaskAsAgent(w.user, actor, theirs.id, { fields: { title: 'mine' }, todos: {} }),
      ),
    ).toBe('notFound');
    expect(await statusOf(theirs.id)).toBe('queued');
    await Agent.update({ boardScope: 'reach' }, { where: { id: w.worker.id } });
  });
});
