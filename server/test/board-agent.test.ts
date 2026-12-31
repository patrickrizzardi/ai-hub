import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RowUpdatedMessage } from '../../shared/validation/RowUpdated';
import type { TaskStatus, TaskView } from '../../shared/validation/Board';
import { startHarness } from './harness';
import { until } from './polling';
import type { Harness } from './harness';

/*
 * What an agent may do to the board (modules/board/permission.ts, visibility.ts, moves.ts,
 * tasks.ts), called through the module over the real migrations and a real database. High tier
 * (authorization: a wrong rule lets an agent move, read or rewrite a card it has no business with),
 * so the edges are tables and each case is a named row; the mechanism is tested here once, and the
 * tool layer that calls it is one flow in board-tools.test.ts. Eight contracts, each a test or a
 * table of named rows: the moves, accept, an assignee's unblock, who may edit, the notes version,
 * visibility, the hold of a plan awaiting the owner's approval (board/planApproval.ts), and the
 * cross-user negative. Run with the compose stack up: see harness.ts.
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
  // the owner made it a board admin; it has no seat and no delegate line
  admin: Seated;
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
  const agent = async (name: string, boardAdmin = false): Promise<Seated> => {
    const row = await Agent.create({
      userId: user,
      name,
      definition: name,
      defaultModel: 'haiku',
      defaultEffort: 'low',
      boardAdmin,
    });
    const session = crypto.randomUUID();
    await Session.create({ id: session, accountId, userId: user, agentId: row.id });
    return { id: row.id, session };
  };
  const [worker, lead, otherLead, stranger, triage, reviewer, queuedGrant, blockedGrant, admin] =
    await Promise.all([
      agent('Worker'),
      agent('Lead'),
      agent('OtherLead'),
      agent('Stranger'),
      agent('Triage'),
      agent('Reviewer'),
      agent('QueuedGrant'),
      agent('BlockedGrant'),
      agent('Admin', true),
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
    admin,
  };
});

afterAll(async () => {
  await h.stop();
});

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

// A queued card assigned to the worker, written with one insert. The accept tests start from it
// instead of cardAt: createTask and the owner's move to queued are two whole board writes, each
// with its own post-commit publish, about 24 queries, and the accept under test is about 34.
const queuedCard = async (): Promise<{ id: number }> => {
  const { default: Task } = await import('../database/models/Task');
  return Task.create({
    userId: w.user,
    title: 'card',
    status: 'queued',
    assignedAgentId: w.worker.id,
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

const moveBy = async (agent: Seated, card: Pick<TaskView, 'id'>, to: TaskStatus) =>
  moves.moveTask(w.user, actorOf(agent), card.id, {
    to,
    ...(to === 'blocked' ? { reason: 'stuck' } : {}),
  });

// One step on the card, so an agent's finishing move is not the stepless one; answers its id.
const addStep = async (id: number, done = false, text = 'step'): Promise<number> => {
  const { default: TaskTodo } = await import('../database/models/TaskTodo');
  const row = await TaskTodo.create({ taskId: id, userId: w.user, text, done });
  return Number(row.id);
};

const setDone = async (stepId: number, done: boolean): Promise<void> => {
  const { default: TaskTodo } = await import('../database/models/TaskTodo');
  await TaskTodo.update({ done }, { where: { id: stepId } });
};

const statusOf = async (id: number): Promise<TaskStatus> => {
  const { default: Task } = await import('../database/models/Task');
  const row = await Task.findByPk(id);
  if (row === null) throw new Error('no card');
  return row.status;
};

describe('an agent finishing a card', () => {
  type Steps = 'none' | 'open' | 'ticked';
  type Row = [string, TaskStatus, 'agent' | 'owner', Steps, string | undefined, string | 'refused'];
  test.each<Row>([
    ['zero steps, no reason: to needsReview', 'needsReview', 'agent', 'none', undefined, 'refused'],
    ['zero steps, no reason: to done', 'done', 'agent', 'none', undefined, 'refused'],
    ['zero steps, blank reason', 'done', 'agent', 'none', '  ', 'refused'],
    ['zero steps with noSteps: to needsReview', 'needsReview', 'agent', 'none', 'a typo', 'a typo'],
    ['zero steps with noSteps: to done', 'done', 'agent', 'none', 'a typo', 'a typo'],
    ['one unticked step: to needsReview', 'needsReview', 'agent', 'open', undefined, 'refused'],
    ['one unticked step: to done', 'done', 'agent', 'open', undefined, 'refused'],
    ['one unticked step: noSteps does not skip it', 'done', 'agent', 'open', 'unused', 'refused'],
    ['one ticked step, no reason', 'needsReview', 'agent', 'ticked', undefined, 'allowed'],
    ['one ticked step: noSteps is ignored', 'done', 'agent', 'ticked', 'unused', 'allowed'],
    ['the owner with zero steps', 'done', 'owner', 'none', undefined, 'allowed'],
    ['the owner with an unticked step', 'done', 'owner', 'open', undefined, 'allowed'],
  ])(
    "High: %s (bug: a worker ending a card with no steps and no stated reason, so the board shows work nobody can see was planned; or noSteps overriding a card that has steps, or binding the owner; or a worker finishing with a step it never ticked, so the owner's live view of the work shows nothing was done)",
    async (...[_name, to, who, steps, noSteps, expected]) => {
      const card = await cardAt('inProgress');
      if (steps !== 'none') await addStep(card.id, steps === 'ticked');
      const request = { to, ...(noSteps === undefined ? {} : { noSteps }) };
      const move = moves.moveTask(
        w.user,
        who === 'owner' ? owner : actorOf(w.worker),
        card.id,
        request,
      );
      if (expected === 'refused') {
        expect(await attempt(move)).toBe('refused');
        expect(await statusOf(card.id)).toBe('inProgress');
        return;
      }
      await move;
      expect(await statusOf(card.id)).toBe(to);
      const { default: TaskEvent } = await import('../database/models/TaskEvent');
      const event = await TaskEvent.findOne({
        where: { taskId: card.id },
        order: [['id', 'DESC']],
      });
      expect(event?.note ?? null).toBe(expected === 'allowed' ? null : expected);
    },
  );
});

describe('an agent finishing a card with unticked steps', () => {
  test("High: the refusal lists each open step with its id and text (bug: the refusal not naming each open step, so the agent cannot tick or skip it; a skip that is not kept in the history, or that ticks the step (hiding that it was not done); a skip naming a step of another card, a ticked step or no reason passing; a lead moving a card on from needsReview being held to the worker's gate)", async () => {
    const card = await cardAt('inProgress');
    const first = await addStep(card.id, false, 'write the gate');
    const second = await addStep(card.id, false, 'decided: use skippedSteps');
    await addStep(card.id, true, 'already ticked');
    const error = await moves
      .moveTask(w.user, actorOf(w.worker), card.id, { to: 'needsReview' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BoardError);
    const { message } = error as Error;
    expect(message).toContain(`stepId ${first}: write the gate`);
    expect(message).toContain(`stepId ${second}: decided: use skippedSteps`);
    expect(message).not.toContain('already ticked');
  });

  test('a skip with a reason finishes the card, writes the reason into the history and leaves the step unticked', async () => {
    const card = await cardAt('inProgress');
    const ticked = await addStep(card.id, false, 'build it');
    const skipped = await addStep(card.id, false, 'log: B7 done');
    await setDone(ticked, true);
    await moves.moveTask(w.user, actorOf(w.worker), card.id, {
      to: 'needsReview',
      skippedSteps: [{ stepId: skipped, reason: ' it is a log line, kept in the notes ' }],
    });
    expect(await statusOf(card.id)).toBe('needsReview');
    const { default: TaskEvent } = await import('../database/models/TaskEvent');
    const event = await TaskEvent.findOne({ where: { taskId: card.id }, order: [['id', 'DESC']] });
    expect(event?.note).toBe(
      `Skipped step #${skipped} "log: B7 done": it is a log line, kept in the notes`,
    );
    const { default: TaskTodo } = await import('../database/models/TaskTodo');
    expect((await TaskTodo.findByPk(skipped))?.done).toBe(false);
  });

  test('skipping one open step does not let the card finish past another', async () => {
    const card = await cardAt('inProgress');
    const skipped = await addStep(card.id, false, 'log: B7 done');
    const unskipped = await addStep(card.id, false, 'write the gate');
    const error = await moves
      .moveTask(w.user, actorOf(w.worker), card.id, {
        to: 'needsReview',
        skippedSteps: [{ stepId: skipped, reason: 'a log line' }],
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BoardError);
    expect((error as Error).message).toContain(`stepId ${unskipped}: write the gate`);
    expect((error as Error).message).not.toContain('log: B7 done');
    expect(await statusOf(card.id)).toBe('inProgress');
  });

  test.each([
    ['a step that is not on the card', 'elsewhere', 'not a step of this card'],
    ['a step that is already ticked', 'ticked', 'already ticked'],
    ['an empty reason', 'blank', 'gives no reason'],
  ] as const)('a skip naming %s is refused, saying which', async (_name, bad, said) => {
    const card = await cardAt('inProgress');
    const open = await addStep(card.id, false, 'open step');
    const ticked = await addStep(card.id, true, 'ticked step');
    const otherCard = await cardAt('inProgress');
    const elsewhere = await addStep(otherCard.id, false, 'other card step');
    const skippedSteps = {
      elsewhere: [{ stepId: elsewhere, reason: 'because' }],
      ticked: [
        { stepId: open, reason: 'because' },
        { stepId: ticked, reason: 'because' },
      ],
      blank: [{ stepId: open, reason: '  ' }],
    }[bad];
    const error = await moves
      .moveTask(w.user, actorOf(w.worker), card.id, { to: 'done', skippedSteps })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BoardError);
    expect((error as Error).message).toContain(said);
    expect(await statusOf(card.id)).toBe('inProgress');
  });

  test('a lead moving a card on from needsReview is not held to the gate', async () => {
    const card = await cardAt('needsReview');
    await addStep(card.id, false, 'never ticked');
    await moveBy(w.lead, card, 'done');
    expect(await statusOf(card.id)).toBe('done');
  });
});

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
    ['lead moves anywhere: needsReview to done', 'lead', 'needsReview', 'done', true, 'allowed'],
    [
      'done is finished work: lead cannot move backlog to done',
      'lead',
      'backlog',
      'done',
      true,
      'refused',
    ],
    [
      'done is finished work: lead cannot move queued to done',
      'lead',
      'queued',
      'done',
      true,
      'refused',
    ],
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
  ])(
    "High: %s (bug: a rule that lets an agent move a card it has no claim on (a lead of someone else's report, a stranger, a grant on a neighbouring status), or refuses one it should (the assignee's finishing moves, a lead's any-to-any, a grant's move out), or lets queued to inProgress through move_task, which would start work without accept's checks, or any agent releasing a card blocked on Patrick (the assignee that blocked it, or its lead))",
    async (...[_name, who, from, to, assigned, expected, onPatrick]) => {
      const card =
        onPatrick === undefined
          ? await cardAt(from, assigned ? w.worker : null)
          : await moves.moveTask(w.user, actorOf(w.worker), (await cardAt('inProgress')).id, {
              to: 'blocked',
              reason: 'needs a call',
              blockedBy: 'owner',
            });
      // this table is about who may move, not about steps (the table below)
      await addStep(card.id, true);
      const agent = w[who];
      expect(await attempt(moveBy(agent, card, to))).toBe(expected);
      expect(await statusOf(card.id)).toBe(expected === 'allowed' ? to : from);
    },
  );
});

describe('a card waiting on Patrick', () => {
  const onPatrick = async (): Promise<TaskView> =>
    moves.moveTask(w.user, actorOf(w.worker), (await cardAt('inProgress')).id, {
      to: 'blocked',
      reason: 'needs a call',
      blockedBy: 'owner',
    });

  test('High: a grant holder on blocked cannot release it (bug: a grant on blocked letting its holder release a blockedBy owner card, which only the owner moves)', async () => {
    const blocked = await onPatrick();
    expect(await attempt(moveBy(w.blockedGrant, blocked, 'queued'))).toBe('refused');
  });

  test('High: the owner releases it (bug: the owner refused the release of a card waiting on them)', async () => {
    const blocked = await onPatrick();
    const released = await moves.moveTask(w.user, owner, blocked.id, { to: 'queued' });
    expect(released.status).toBe('queued');
  });
});

describe('the dependency gate for an agent', () => {
  test('High: a lead cannot move a card into inProgress while a dependency is short (bug: a lead moving a card into inProgress while its dependency is short, round the accept the gate used to guard)', async () => {
    const dependency = await cardAt('backlog');
    const card = await cardAt('backlog', w.worker, { dependsOn: [dependency.id] });
    expect(await attempt(moveBy(w.lead, card, 'inProgress'))).toBe('refused');
    expect(await statusOf(card.id)).toBe('backlog');
  });

  test('High: a lead can once the dependency is done (bug: the gate still refusing once the dependency is done)', async () => {
    const dependency = await cardAt('backlog');
    const card = await cardAt('backlog', w.worker, { dependsOn: [dependency.id] });
    await moves.moveTask(w.user, owner, dependency.id, { to: 'done' });
    expect(await attempt(moveBy(w.lead, card, 'inProgress'))).toBe('allowed');
  });
});

describe('accept', () => {
  test('High: accept is refused while a dependency is short (bug: a card started while a dependency is short of the gate)', async () => {
    const dependency = await cardAt('inReview');
    const card = await cardAt('queued', w.worker, { dependsOn: [dependency.id] });
    expect(await attempt(moves.acceptTask(w.user, actorOf(w.worker), card.id))).toBe('refused');
  });

  test('High: only the assigned agent accepts: a stranger finds no card, a lead is refused (bug: a card started by an agent it is not assigned to)', async () => {
    const card = await cardAt('queued');
    expect(await attempt(moves.acceptTask(w.user, actorOf(w.stranger), card.id))).toBe('notFound');
    expect(await attempt(moves.acceptTask(w.user, actorOf(w.lead), card.id))).toBe('refused');
  });

  test("High: two sessions racing to accept: one wins and is recorded, the other is refused (bug: two sessions of one agent both taking a card (the accept's row lock dropped), or the loser failing with anything but the conflict, or the accepting session not recorded. The test holds the card's row itself, starts both accepts, and lets go as soon as one of them has reached the card, so the wait ends however slowly the second accept arrives. An accept that locks the row is found waiting in its SELECT ... FOR UPDATE; one that reads the card without the lock is found in its transaction with a plain read of the card, and the test fails on it. The second accept may overlap the first or arrive after it commits: either way it finds the card accepted)", async () => {
    const { sequelize } = await import('../database/models');
    const card = await queuedCard();
    const locked = Promise.withResolvers<void>();
    const seen = { locking: 0, unlocked: 0 };
    // The pool is three connections: the holder's, which also counts the waiters, and the two accepts'.
    const holder = sequelize.transaction(async (transaction) => {
      await sequelize.query('SELECT "id" FROM "tasks" WHERE "id" = :id FOR UPDATE', {
        replacements: { id: card.id },
        transaction,
      });
      locked.resolve();
      await until(
        async () => {
          // pg_stat_activity is read once per transaction and kept; clear it so each poll is fresh
          await sequelize.query('SELECT pg_stat_clear_snapshot()', { transaction });
          const [row] = (await sequelize.query(
            `SELECT
             (count(*) FILTER (WHERE query LIKE '%FOR UPDATE%' AND wait_event_type = 'Lock'))::int
               AS "locking",
             (count(*) FILTER (WHERE query NOT LIKE '%FOR UPDATE%'))::int AS "unlocked"
             FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid()
              AND state IN ('active', 'idle in transaction') AND query LIKE '%"tasks"%'`,
            { type: 'SELECT', transaction },
          )) as Array<{ locking: number; unlocked: number }>;
          seen.locking = row?.locking ?? 0;
          seen.unlocked = row?.unlocked ?? 0;
          return seen.locking !== 0 || seen.unlocked !== 0;
        },
        { unlimited: true, intervalMs: 1 },
      );
    });
    await locked.promise;
    const racing = Promise.allSettled([
      moves.acceptTask(w.user, actorOf(w.worker), card.id),
      moves.acceptTask(w.user, actorOf(w.worker, w.worker2), card.id),
    ]);
    await holder;
    const results = await racing;
    // an accept reached the held card waiting to lock it, and none read it unlocked
    expect(seen.unlocked).toBe(0);
    expect(seen.locking).toBeGreaterThanOrEqual(1);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const winner = results.find((result) => result.status === 'fulfilled');
    const loser = results.find((result) => result.status === 'rejected');
    const accepted = winner?.status === 'fulfilled' ? winner.value : undefined;
    expect(accepted?.status).toBe('inProgress');
    expect([w.worker.session, w.worker2]).toContain(accepted?.acceptedSessionId ?? '');
    const error = loser?.status === 'rejected' ? loser.reason : undefined;
    expect(error).toBeInstanceOf(BoardError);
    expect([(error as InstanceType<typeof BoardError>).kind, (error as Error).message]).toEqual([
      'conflict',
      expect.stringContaining('already accepted'),
    ]);
  });

  test('High: the accepting session clears when the card leaves inProgress (bug: the accepting session still recorded after the card leaves inProgress (the database check would also refuse that))', async () => {
    const card = await queuedCard();
    await moves.acceptTask(w.user, actorOf(w.worker), card.id);
    await addStep(card.id, true);
    const done = await moveBy(w.worker, card, 'done');
    expect(done).toMatchObject({ status: 'done', acceptedSessionId: null });
  });

  test('High: an assignee unblocks a card it blocked itself and holds it again (bug: an unblock that leaves no session on the card)', async () => {
    const own = await cardAt('inProgress');
    await moveBy(w.worker, own, 'blocked');
    const back = await moveBy(w.worker, own, 'inProgress');
    expect(back).toMatchObject({ status: 'inProgress', acceptedSessionId: w.worker.session });
  });

  test("High: an assignee cannot unblock a card its lead blocked, the lead can (bug: an assignee unblocking a card somebody else blocked (the lead, or the hub's end-of-task gate))", async () => {
    const theirs = await cardAt('inProgress');
    await moves.moveTask(w.user, actorOf(w.lead), theirs.id, { to: 'blocked', reason: 'hold' });
    expect(await attempt(moveBy(w.worker, theirs, 'inProgress'))).toBe('refused');
    expect(await attempt(moveBy(w.lead, theirs, 'inProgress'))).toBe('allowed');
  });
});

type Who2 = 'worker' | 'lead' | 'stranger' | 'triage' | 'depends';

describe('an agent editing a card', () => {
  test.each<[string, Who2, boolean]>([
    ['assignee', 'worker', true],
    ['lead', 'lead', true],
    ['creator', 'stranger', true],
    ['grant holder on its status', 'triage', true],
    ['an agent that only sees it as a dependency', 'depends', false],
  ])(
    'High: edit by %s: %p (bug: an agent that merely sees a card (its dependency, an `all` scope) rewriting it, or a role the contract names (assignee, lead, creator, grant holder) refused)',
    async (_name, who, allowed) => {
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
    },
  );

  // The agent's own edits to a card the owner has since given notes: the version it read, the
  // owner's notes, and the agent that holds the card.
  const ownerNoted = async () => {
    const card = await cardAt('inProgress');
    const ownerEdit = await tasks.updateTask(w.user, card.id, {
      version: card.version,
      notes: 'owner notes',
    });
    return { card, ownerEdit, actor: actorOf(w.worker) };
  };

  test("High: a notes edit without the version it read is refused (bug: an agent's notes edit going through with no version to check)", async () => {
    const { card, actor } = await ownerNoted();
    await expect(
      tasks.updateTaskAsAgent(w.user, actor, card.id, { fields: { notes: 'mine' }, todos: {} }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });

  test("High: a notes edit against a stale version conflicts and carries the owner notes (bug: an agent's notes edit silently overwriting a newer owner edit)", async () => {
    const { card, ownerEdit, actor } = await ownerNoted();
    await expect(
      tasks.updateTaskAsAgent(w.user, actor, card.id, {
        version: card.version,
        fields: { notes: 'agent notes' },
        todos: {},
      }),
    ).rejects.toMatchObject({
      kind: 'conflict',
      current: { version: ownerEdit.version, notes: 'owner notes' },
    });
  });

  test("High: other fields and new steps need no version, bump it, and are published (bug: other fields refused for want of a version, or an agent's write never published)", async () => {
    const { card, ownerEdit, actor } = await ownerNoted();
    published = [];
    const plain = await tasks.updateTaskAsAgent(w.user, actor, card.id, {
      version: card.version,
      fields: { exitTest: 'it runs' },
      todos: { add: ['first', 'second'] },
    });
    expect(plain.task).toMatchObject({ exitTest: 'it runs', notes: 'owner notes' });
    expect(plain.task.version).toBe(ownerEdit.version + 1);
    expect(published.filter((message) => message.kind === 'task')).toHaveLength(1);
    expect(published.filter((message) => message.kind === 'taskTodo').length).toBeGreaterThan(0);
  });

  test("High: a checklist tick and reorder leave the card version alone (bug: a checklist tick bumping the card's version (and so making the owner's open edit stale))", async () => {
    const { card, actor } = await ownerNoted();
    const added = await tasks.updateTaskAsAgent(w.user, actor, card.id, {
      fields: {},
      todos: { add: ['first', 'second'] },
    });
    const [first, second] = added.todos;
    published = [];
    const ticked = await tasks.updateTaskAsAgent(w.user, actor, card.id, {
      fields: {},
      todos: { tick: [{ id: first?.id ?? 0, done: true }], order: [second?.id ?? 0] },
    });
    expect(ticked.task.version).toBe(added.task.version);
    expect(ticked.todos.map((todo) => [todo.text, todo.done, todo.position])).toEqual([
      ['first', true, 1],
      ['second', false, 0],
    ]);
    expect(published.filter((message) => message.kind === 'task')).toHaveLength(0);
  });

  test('High: a notes edit with the current version is saved and published (bug: a notes edit with the current version refused, or saved without bumping it)', async () => {
    const card = await cardAt('inProgress');
    published = [];
    const saved = await tasks.updateTaskAsAgent(w.user, actorOf(w.worker), card.id, {
      version: card.version,
      fields: { notes: 'agent notes' },
      todos: {},
    });
    expect(saved.task).toMatchObject({ notes: 'agent notes', version: card.version + 1 });
    expect(published.filter((message) => message.kind === 'task')).toHaveLength(1);
  });

  test('High: a tick of an unknown todo is refused (bug: a tick of a todo that is not on the card going through)', async () => {
    const card = await cardAt('inProgress');
    await expect(
      tasks.updateTaskAsAgent(w.user, actorOf(w.worker), card.id, {
        fields: {},
        todos: { tick: [{ id: 999_999_999, done: true }] },
      }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });
});

describe('assigning and depending', () => {
  type Outcome = 'allowed' | 'refused' | 'notFound';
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
  ])(
    "High: %s (bug: an agent taking a card by assigning it to itself (as creator or grant holder), clearing its own card's dependencies to skip the gate, or naming a card it cannot see in dependsOn to read it; a lead refused the assigning and depending the contract gives it. A card the agent cannot see answers as a missing one, so a probe learns nothing)",
    async (_name, run, expected) => {
      expect(await run()).toBe(expected);
    },
  );

  test.each([
    ['another agent', 'stranger'],
    ['itself', 'worker'],
  ] as const)(
    "High: an agent cannot create a card assigned to %s (bug: create_task as a way round update_task's rule, assigning a card to an agent the creator does not lead, itself included)",
    async (_name, who) => {
      await expect(
        tasks.createTask(w.user, actorOf(w.stranger), {
          title: 'new',
          assignedAgentId: w[who].id,
        }),
      ).rejects.toMatchObject({ kind: 'invalid' });
    },
  );

  test('High: an unseen dependency answers as a missing one (bug: the refusal for an unseen dependency differing from a missing one, so an agent could tell which card ids exist)', async () => {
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

describe('a board admin', () => {
  type Outcome = 'allowed' | 'refused' | 'notFound';

  const dependsOnOf = async (id: number): Promise<Array<number>> => {
    const { default: TaskDependency } = await import('../database/models/TaskDependency');
    return (await TaskDependency.findAll({ where: { taskId: id } }))
      .map((row) => row.dependsOnId)
      .sort((a, b) => a - b);
  };

  const assigneeOf = async (id: number): Promise<number | null> => {
    const { default: Task } = await import('../database/models/Task');
    return (await Task.findByPk(id))?.assignedAgentId ?? null;
  };

  test.each<
    [
      name: string,
      who: keyof Pick<World, 'admin' | 'triage' | 'stranger'>,
      fields: (dependency: number) => Parameters<Tasks['updateTaskAsAgent']>[3]['fields'],
      expected: Outcome,
    ]
  >([
    [
      'admin reassigns to an agent it does not lead',
      'admin',
      () => ({ assignedAgentId: w.otherLead.id }),
      'allowed',
    ],
    ['admin unassigns', 'admin', () => ({ assignedAgentId: null }), 'allowed'],
    [
      'admin changes the dependencies',
      'admin',
      (dependency) => ({ dependsOn: [dependency] }),
      'allowed',
    ],
    ['admin edits the title', 'admin', () => ({ title: 'renamed' }), 'allowed'],
    [
      'admin cannot name a card that does not exist',
      'admin',
      () => ({ dependsOn: [999_999_999] }),
      'notFound',
    ],
    [
      'a grant holder that sees the card cannot reassign it',
      'triage',
      () => ({ assignedAgentId: w.otherLead.id }),
      'refused',
    ],
    [
      'a grant holder that sees the card cannot change its dependencies',
      'triage',
      (dependency) => ({ dependsOn: [dependency] }),
      'refused',
    ],
    [
      'a stranger that does not see the card finds none',
      'stranger',
      () => ({ assignedAgentId: w.otherLead.id }),
      'notFound',
    ],
  ])(
    "High: %s (bug: the lead-line checks still binding an admin (the exit check: a card reassigned to another agent plus a dependency edit, by an agent that leads nobody); or the same calls opening to an agent that is no admin (a grant holder that sees the card, or a stranger that does not). One row per caller and call; the card is the worker's, which neither the admin nor the grant holder leads)",
    async (_name, who, fields, expected) => {
      const dependency = await cardAt('backlog', w.stranger);
      const card = await cardAt('backlog', w.worker);
      const outcome = await attempt(
        tasks.updateTaskAsAgent(w.user, actorOf(w[who]), card.id, {
          fields: fields(dependency.id),
          todos: {},
        }),
      );
      expect(outcome).toBe(expected);
      if (expected !== 'allowed') {
        expect(await assigneeOf(card.id)).toBe(w.worker.id);
        expect(await dependsOnOf(card.id)).toEqual([]);
      }
    },
  );

  test("High: an admin creates a card assigned to any agent, depending on a card it did not make (bug: the admin's assign power missing on create, where the check runs with no card yet)", async () => {
    const dependency = await cardAt('backlog', w.stranger);
    const made = await tasks.createTask(w.user, actorOf(w.admin), {
      title: 'made',
      assignedAgentId: w.worker.id,
      dependsOn: [dependency.id],
    });
    expect(made.assignedAgentId).toBe(w.worker.id);
    expect(await dependsOnOf(made.id)).toEqual([dependency.id]);
  });

  test('High: an admin sees every card (bug: "any card" without sight, so assertSees refuses the admin\'s call as "not found", or the board it reads leaves a card out)', async () => {
    const unrelated = await cardAt('inProgress', w.stranger);
    const read = await reads.readTaskAs(w.user, w.admin.id, unrelated.id);
    expect(read.task.id).toBe(unrelated.id);
    expect(
      (await reads.readBoardAs(w.user, w.admin.id, {})).tasks.map((task) => task.id),
    ).toContain(unrelated.id);
  });

  test.each<[string, () => Promise<unknown>]>([
    [
      'accept_task on a queued card assigned to someone else',
      async () => moves.acceptTask(w.user, actorOf(w.admin), (await queuedCard()).id),
    ],
    [
      'a move of a card it does not lead',
      async () => moveBy(w.admin, await cardAt('inProgress', w.worker), 'needsReview'),
    ],
    [
      'a move out of blocked of a card that waits on Patrick',
      async () => {
        const blocked = await moves.moveTask(
          w.user,
          actorOf(w.worker),
          (await cardAt('inProgress')).id,
          { to: 'blocked', reason: 'needs a call', blockedBy: 'owner' },
        );
        return moveBy(w.admin, blocked, 'queued');
      },
    ],
  ])(
    'High: an admin is refused %s (bug: board admin read as a move power, so an admin starts a card for another agent, releases one that waits on the owner, or moves a card it leads nothing of)',
    async (_name, attemptMove) => {
      expect(await attempt(attemptMove())).toBe('refused');
    },
  );
});

describe('reassigning a card that is being worked', () => {
  // The card as the worker holds it: accepted by the worker's session, in progress.
  const heldByWorker = async (): Promise<TaskView> => {
    const card = await queuedCard();
    await moves.acceptTask(w.user, actorOf(w.worker), card.id);
    const { default: Task } = await import('../database/models/Task');
    const row = await Task.findByPk(card.id);
    expect(row?.status).toBe('inProgress');
    expect(row?.acceptedSessionId).toBe(w.worker.session);
    return (await reads.readTaskAs(w.user, w.worker.id, card.id)).task;
  };

  const rowOf = async (id: number) => {
    const { default: Task } = await import('../database/models/Task');
    const row = await Task.findByPk(id);
    if (row === null) throw new Error('no card');
    return row;
  };

  const lastEvent = async (id: number) => {
    const { default: TaskEvent } = await import('../database/models/TaskEvent');
    return TaskEvent.findOne({ where: { taskId: id }, order: [['id', 'DESC']] });
  };

  test.each<[string, (card: TaskView) => Promise<unknown>, 'owner' | 'agent']>([
    [
      'the owner',
      async (card) =>
        tasks.updateTask(w.user, card.id, {
          version: card.version,
          assignedAgentId: w.stranger.id,
        }),
      'owner',
    ],
    [
      'a lead clearing the assignee',
      async (card) =>
        tasks.updateTaskAsAgent(w.user, actorOf(w.lead), card.id, {
          fields: { assignedAgentId: null },
          todos: {},
        }),
      'agent',
    ],
    [
      'a board admin handing it to an agent it does not lead',
      async (card) =>
        tasks.updateTaskAsAgent(w.user, actorOf(w.admin), card.id, {
          fields: { assignedAgentId: w.stranger.id },
          todos: {},
        }),
      'agent',
    ],
  ])(
    "High: %s puts the card back in queued, released by its holder (bug: the assignee of an inProgress card changing while the card stays inProgress, held by the old agent's session, so the old agent can no longer finish it (it is not the assignee) and the new assignee holds a card it never accepted. One row per kind of editor: the owner, a lead (of the old assignee, clearing it) and a board admin)",
    async (_name, edit, actorKind) => {
      const card = await heldByWorker();
      await edit(card);
      const row = await rowOf(card.id);
      expect(row.status).toBe('queued');
      expect(row.acceptedSessionId).toBeNull();
      const event = await lastEvent(card.id);
      expect([event?.fromStatus, event?.toStatus, event?.actorKind]).toEqual([
        'inProgress',
        'queued',
        actorKind,
      ]);
      expect(event?.note).toContain('Reassigned');
    },
  );

  test('High: the new assignee starts it with accept_task, the old one cannot finish it (bug: a requeued card nobody can start, or the old holder still able to finish it)', async () => {
    const card = await heldByWorker();
    await tasks.updateTask(w.user, card.id, {
      version: card.version,
      assignedAgentId: w.stranger.id,
    });
    // the old holder no longer sees the card at all, so it answers as a missing one
    expect(await attempt(moveBy(w.worker, card, 'needsReview'))).not.toBe('allowed');
    await moves.acceptTask(w.user, actorOf(w.stranger), card.id);
    const row = await rowOf(card.id);
    expect([row.status, row.assignedAgentId, row.acceptedSessionId]).toEqual([
      'inProgress',
      w.stranger.id,
      w.stranger.session,
    ]);
  });

  test.each<[string, TaskStatus, boolean]>([
    ['inProgress, same assignee sent again', 'inProgress', true],
    ['blocked', 'blocked', false],
    ['needsReview', 'needsReview', false],
    ['queued', 'queued', false],
  ])(
    'High: a %s card keeps its status (bug: a card requeued by an edit that leaves its assignee as it is, or one in any other status pulled back to queued by a reassign)',
    async (_name, status, sameAssignee) => {
      const card = await cardAt(status);
      await tasks.updateTask(w.user, card.id, {
        version: card.version,
        assignedAgentId: sameAssignee ? w.worker.id : w.stranger.id,
      });
      expect((await rowOf(card.id)).status).toBe(status);
    },
  );
});

describe('what an agent sees', () => {
  const seen: Record<
    'dependency' | 'own' | 'reports' | 'unrelated' | 'made' | 'backlogged',
    number
  > = { dependency: 0, own: 0, reports: 0, unrelated: 0, made: 0, backlogged: 0 };

  beforeAll(async () => {
    const dependency = await cardAt('inReview', w.stranger);
    seen.dependency = dependency.id;
    seen.own = (await cardAt('queued', w.worker, { dependsOn: [dependency.id] })).id;
    seen.reports = (await cardAt('inProgress', w.worker)).id;
    seen.unrelated = (await cardAt('inProgress', w.stranger)).id;
    seen.made = (await tasks.createTask(w.user, actorOf(w.lead), { title: 'lead made' })).id;
    seen.backlogged = (await cardAt('backlog', w.stranger)).id;
  });

  const idsOf = async (agent: Seated) =>
    (await reads.readBoardAs(w.user, agent.id, {})).tasks.map((task) => task.id);

  test("High: reach shows an agent its own cards and their dependencies, not an unrelated one (bug: the reach scope leaking a card outside its own, its dependencies, its reports', its grants' and its own creations)", async () => {
    const workerSees = await idsOf(w.worker);
    expect(workerSees).toContain(seen.own);
    expect(workerSees).toContain(seen.dependency);
    expect(workerSees).not.toContain(seen.unrelated);
  });

  test("High: reach shows a lead its reports cards and its own creations, not an unrelated one (bug: the reach scope leaking a card outside its own, its dependencies, its reports', its grants' and its own creations)", async () => {
    const leadSees = await idsOf(w.lead);
    expect(leadSees).toContain(seen.reports);
    expect(leadSees).toContain(seen.made);
    expect(leadSees).not.toContain(seen.unrelated);
  });

  test("High: reach shows a grant holder the cards at its granted status (bug: the reach scope leaking a card outside its own, its dependencies, its reports', its grants' and its own creations)", async () => {
    expect(await idsOf(w.triage)).toContain(seen.backlogged);
  });

  test('High: the all scope shows an agent everything (bug: the "all" scope hiding a card)', async () => {
    await Agent.update({ boardScope: 'all' }, { where: { id: w.stranger.id } });
    try {
      expect(await idsOf(w.stranger)).toEqual(
        expect.arrayContaining([seen.own, seen.reports, seen.unrelated]),
      );
    } finally {
      await Agent.update({ boardScope: 'reach' }, { where: { id: w.stranger.id } });
    }
  });

  test('High: a hidden card answers as a missing one (bug: a hidden card answering differently from a missing one, which would let an agent probe the board)', async () => {
    const hidden = await reads
      .readTaskAs(w.user, w.worker.id, seen.unrelated)
      .catch((error) => error);
    const missing = await reads
      .readTaskAs(w.user, w.worker.id, 999_999_999)
      .catch((error) => error);
    expect(hidden).toBeInstanceOf(BoardError);
    expect(hidden).toMatchObject({ kind: 'notFound', message: missing.message });
  });

  test('Medium: a card read carries its dependencies with their status', async () => {
    const detail = await reads.readTaskAs(w.user, w.worker.id, seen.own);
    expect(detail.dependencies).toEqual([
      { id: seen.dependency, status: 'inReview', title: 'card' },
    ]);
  });
});

describe("a plan held for the owner's approval", () => {
  type Approval = 'pending' | 'approved' | 'rejected' | null;

  // Every plan belongs to a project (migration 93): one for this block's plans, made once.
  let projectId: number | null = null;
  const project = async (): Promise<number> => {
    projectId ??= await h.newProject(w.user, 'held plans');
    return projectId;
  };

  // A queued plan with a queued card for the worker; with 'pending' it is held on an approval card
  // the lead's session filed for the owner, as a planning commit held a plan before the owner's
  // draft review became the approval (nothing files one now, so the test writes the state itself).
  // Any other approval is written straight onto the plan.
  const planWith = async (
    approval: Approval,
    parentPlanId: number | null = null,
  ): Promise<{ plan: number; card: number; asks: number | null }> => {
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const { inBoardTransaction } = await import('../modules/board/write');
    const plan = await BoardPlan.create({
      userId: w.user,
      projectId: await project(),
      title: 'Plan',
      status: 'queued',
      parentPlanId,
      approval: approval === 'pending' ? null : approval,
    });
    const card = await queuedCard();
    const { default: Task } = await import('../database/models/Task');
    await Task.update({ planId: plan.id }, { where: { id: card.id } });
    if (approval !== 'pending') return { plan: plan.id, card: card.id, asks: null };
    const asker = actorOf(w.lead);
    const asks = await inBoardTransaction(w.user, async (write) => {
      const task = await tasks.insertTask(write, asker, { title: 'Approve plan: Plan' });
      await moves.fileForOwner(write, asker, task, 'Approve or reject plan');
      await plan.update(
        { approval: 'pending', approvalTaskId: task.id },
        { transaction: write.transaction },
      );
      return task.id;
    });
    return { plan: plan.id, card: card.id, asks };
  };

  const refusal = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof BoardError && error.kind === 'conflict') return error.message;
      throw error;
    }
    return 'allowed';
  };

  test.each<[string, (card: number) => Promise<unknown>]>([
    [
      'the assignee accepting it',
      async (card) => moves.acceptTask(w.user, actorOf(w.worker), card),
    ],
    [
      'the owner starting it',
      async (card) => moves.moveTask(w.user, owner, card, { to: 'inProgress' }),
    ],
    [
      'a lead unblocking it',
      async (card) => {
        await moveBy(w.lead, { id: card }, 'blocked');
        return moveBy(w.lead, { id: card }, 'inProgress');
      },
    ],
    [
      'a grant holder moving it on',
      async (card) => moveBy(w.queuedGrant, { id: card }, 'needsReview'),
    ],
  ])(
    "High: %s is refused while the plan awaits approval (bug: a path into work that skips the hold, so a card starts on a plan the owner has not approved: the assignee's accept, the owner's own start, a lead's unblock (queued to blocked, then on into inProgress), a grant holder moving it on to needsReview)",
    async (_name, start) => {
      const { card, asks } = await planWith('pending');
      expect(await refusal(start(card))).toContain(
        `awaits the owner's approval in their Inbox (card #${asks ?? 0}). Do nothing on this card`,
      );
    },
  );

  test.each<[string, Approval, Approval, string]>([
    ['an ungated child of a held parent', 'pending', null, 'carries plan #'],
    ['a held child of an approved parent', 'approved', 'pending', 'its plan #'],
  ])(
    "High: %s does not start (bug: the hold read only on the card's own plan, so a plan carrying a held parent starts; or an approved parent taken as approving its child, which is gated on its own commit)",
    async (_name, parentState, childState, says) => {
      const parent = await planWith(parentState);
      const child = await planWith(childState, parent.plan);
      const said = await refusal(moves.acceptTask(w.user, actorOf(w.worker), child.card));
      expect(said).toContain(says);
      expect(said).toContain("awaits the owner's approval");
    },
  );

  test('High: a plan that is not gated holds nothing (bug: the hold applied to plans that are not gated (every plan from before migration 94))', async () => {
    const { card } = await planWith(null);
    expect(await refusal(moves.acceptTask(w.user, actorOf(w.worker), card))).toBe('allowed');
  });

  test('High: an agent cannot move a held card off its plan (bug: an agent taking a held card off its plan (planId null) to start it unapproved)', async () => {
    const { card } = await planWith('pending');
    const moved = tasks.updateTaskAsAgent(w.user, actorOf(w.worker), card, {
      fields: { planId: null },
      todos: {},
    });
    expect(await refusal(moved)).toContain('only the owner moves a card off it');
  });

  const setStatusDirect = async (card: number, status: TaskStatus): Promise<void> => {
    const { default: Task } = await import('../database/models/Task');
    await Task.update({ status }, { where: { id: card } });
  };

  test.each(['pending', 'rejected'] as const)(
    'High: a done card on a %s plan cannot be reopened to work (bug: a card already done when its plan came to hold (re-parented by the owner) reopened to work, because the hold looked only at moves from before work)',
    async (approval) => {
      const { card } = await planWith(approval);
      await setStatusDirect(card, 'done');
      expect(await refusal(moves.moveTask(w.user, owner, card, { to: 'inProgress' }))).toContain(
        approval === 'pending' ? "awaits the owner's approval" : 'was rejected',
      );
      expect(await statusOf(card)).toBe('done');
    },
  );

  test('High: a done card on an approved plan can still be reopened (bug: the fix holding approved plans too, which must run without the owner)', async () => {
    const { card } = await planWith('approved');
    await setStatusDirect(card, 'done');
    expect(await refusal(moves.moveTask(w.user, owner, card, { to: 'inProgress' }))).toBe(
      'allowed',
    );
  });

  const startedCard = async (): Promise<number> => {
    const { id } = await queuedCard();
    await moves.acceptTask(w.user, actorOf(w.worker), id);
    return id;
  };

  const ontoPlan = async (card: number, plan: number): Promise<string> =>
    refusal(
      tasks.updateTaskAsAgent(w.user, actorOf(w.worker), card, {
        fields: { planId: plan },
        todos: {},
      }),
    );

  test.each(['pending', 'rejected'] as const)(
    "High: an agent cannot move an inProgress card onto a %s plan (bug: an agent moving a card whose work started onto a held plan, so a later rejection cancels work the owner never saw on the plan's approval card)",
    async (approval) => {
      const { plan } = await planWith(approval);
      const card = await startedCard();
      expect(await ontoPlan(card, plan)).toContain('only the owner moves a started card onto it');
      expect(await statusOf(card)).toBe('inProgress');
    },
  );

  test("High: an agent can still move a card onto an approved plan, or a queued card onto a held one (bug: the fix holding approved plans, or a card not yet started (a plan's own cards are attached while it awaits approval))", async () => {
    const approved = await planWith('approved');
    expect(await ontoPlan(await startedCard(), approved.plan)).toBe('allowed');
    const held = await planWith('pending');
    expect(await ontoPlan((await queuedCard()).id, held.plan)).toBe('allowed');
  });
});

describe("a board admin and a plan held for the owner's approval", () => {
  // Every plan belongs to a project (migration 93).
  const heldPlan = async (approval: 'pending' | 'rejected'): Promise<{ card: number }> => {
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const { default: Task } = await import('../database/models/Task');
    const plan = await BoardPlan.create({
      userId: w.user,
      projectId: await h.newProject(w.user, 'admin held plans'),
      title: 'Plan',
      status: 'queued',
      approval,
    });
    const card = await Task.create({
      userId: w.user,
      title: 'card',
      status: 'queued',
      assignedAgentId: w.admin.id,
      planId: plan.id,
    });
    return { card: card.id };
  };

  test.each(['pending', 'rejected'] as const)(
    "High: an admin cannot move a card off a %s plan, nor accept it (bug: board admin read as a way past the owner's plan approval: an admin taking a card off a held plan (pending or rejected) to start it unapproved, or starting a held card assigned to itself)",
    async (approval) => {
      const { card } = await heldPlan(approval);
      const off = tasks.updateTaskAsAgent(w.user, actorOf(w.admin), card, {
        fields: { planId: null },
        todos: {},
      });
      await expect(off).rejects.toMatchObject({
        kind: 'conflict',
        message: expect.stringContaining('only the owner moves a card off it'),
      });
      const start = moves.acceptTask(w.user, actorOf(w.admin), card);
      await expect(start).rejects.toMatchObject({
        kind: 'conflict',
        message: expect.stringContaining(approval === 'pending' ? 'awaits' : 'was rejected'),
      });
    },
  );
});

describe('another user', () => {
  let theirs: TaskView;

  beforeAll(async () => {
    const other = await h.newUser();
    theirs = await tasks.createTask(other, owner, { title: 'theirs', status: 'queued' });
    await Agent.update({ boardScope: 'all' }, { where: { id: w.worker.id } });
  });

  afterAll(async () => {
    await Agent.update({ boardScope: 'reach' }, { where: { id: w.worker.id } });
  });

  test("High: user A's agent cannot read user B's card (bug: an agent of user A reading a card of user B (an IDOR), even with boardScope all)", async () => {
    expect(await attempt(reads.readTaskAs(w.user, w.worker.id, theirs.id))).toBe('notFound');
  });

  test("High: user A's agent cannot move user B's card (bug: an agent of user A moving a card of user B (an IDOR), even with boardScope all)", async () => {
    const moved = moves.moveTask(w.user, actorOf(w.worker), theirs.id, { to: 'cancelled' });
    expect(await attempt(moved)).toBe('notFound');
    expect(await statusOf(theirs.id)).toBe('queued');
  });

  test("High: user A's agent cannot edit user B's card (bug: an agent of user A editing a card of user B (an IDOR), even with boardScope all)", async () => {
    const edited = tasks.updateTaskAsAgent(w.user, actorOf(w.worker), theirs.id, {
      fields: { title: 'mine' },
      todos: {},
    });
    expect(await attempt(edited)).toBe('notFound');
  });
});

describe('a session sent for a card', () => {
  const sentCard: { id: number; sibling: number; dependency: number } = {
    id: 0,
    sibling: 0,
    dependency: 0,
  };
  let sentSession = '';
  let otherSession = '';

  beforeAll(async () => {
    const { default: Session } = await import('../database/models/Session');
    const { default: Task } = await import('../database/models/Task');
    sentCard.dependency = (await cardAt('inReview', w.otherLead)).id;
    sentCard.id = (await cardAt('queued', w.lead, { dependsOn: [sentCard.dependency] })).id;
    sentCard.sibling = (await cardAt('queued', w.lead)).id;
    const [session] = await Session.findAll({ where: { id: w.stranger.session } });
    sentSession = w.stranger.session;
    otherSession = crypto.randomUUID();
    await Session.create({
      id: otherSession,
      accountId: session?.accountId ?? 0,
      userId: w.user,
      agentId: w.stranger.id,
    });
    await Session.update({ sentForTaskId: sentCard.id }, { where: { id: sentSession } });
    expect(await Task.count({ where: { id: sentCard.id } })).toBe(1);
  });

  const readAs = async (cardId: number, session: string | undefined) =>
    attempt(reads.readTaskAs(w.user, w.stranger.id, cardId, session));

  test('High: the session reads its card; without the session the same agent finds nothing (bug: a worker dispatched for a card its lead holds finding "Card not found" (visibility was per agent, never per session), or the grant reaching another session of the same agent)', async () => {
    expect(await readAs(sentCard.id, sentSession)).toBe('allowed');
    expect(await readAs(sentCard.id, undefined)).toBe('notFound');
    expect(await readAs(sentCard.id, otherSession)).toBe('notFound');
    const board = await reads.readBoardAs(w.user, w.stranger.id, {}, sentSession);
    expect(board.tasks.map((task) => task.id)).toContain(sentCard.id);
  });

  test('High: it sees that card only: not its dependency, its sibling or their titles (bug: the grant reaching more than the one card (its dependency, a sibling card of the same assignee))', async () => {
    expect(await readAs(sentCard.sibling, sentSession)).toBe('notFound');
    expect(await readAs(sentCard.dependency, sentSession)).toBe('notFound');
    const detail = await reads.readTaskAs(w.user, w.stranger.id, sentCard.id, sentSession);
    expect(detail.dependencies).toEqual([
      { id: sentCard.dependency, status: 'inReview', title: null },
    ]);
  });

  test('High: it still cannot move the card it sees', async () => {
    const moved = moves.moveTask(w.user, actorOf(w.stranger), sentCard.id, { to: 'cancelled' });
    expect(await attempt(moved)).toBe('refused');
    const accepted = moves.acceptTask(w.user, actorOf(w.stranger), sentCard.id);
    expect(await attempt(accepted)).toBe('refused');
    const edited = tasks.updateTaskAsAgent(w.user, actorOf(w.stranger), sentCard.id, {
      fields: { title: 'mine' },
      todos: {},
    });
    expect(await attempt(edited)).toBe('refused');
  });

  test('High: the wake sees the card for the session sent for it only (bug: a watch the sent-for session may set (it sees the card) never waking it, because the wake filtered watchers by what their agent sees, not what their session sees)', async () => {
    const { sightsOf } = await import('../modules/board/watches');
    const sights = await sightsOf(w.user, [
      { sessionId: sentSession, agentId: w.stranger.id },
      { sessionId: otherSession, agentId: w.stranger.id },
    ]);
    expect(sights.get(sentSession)?.has(sentCard.id)).toBe(true);
    expect(sights.get(otherSession)?.has(sentCard.id)).toBe(false);
  });

  test("High: another user's card never reaches a session: the database refuses the link (bug: the grant reaching another user's card)", async () => {
    const { default: Session } = await import('../database/models/Session');
    const other = await h.newUser();
    const theirs = await tasks.createTask(other, owner, { title: 'theirs' });
    await expect(
      Session.update({ sentForTaskId: theirs.id }, { where: { id: otherSession } }),
    ).rejects.toThrow();
    expect(await readAs(theirs.id, otherSession)).toBe('notFound');
  });
});
