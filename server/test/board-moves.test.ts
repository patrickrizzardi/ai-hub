import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RowUpdatedMessage } from '../../shared/validation/RowUpdated';
import { join } from 'node:path';
import type {
  DependencyGate,
  TaskStatus,
  TaskTrigger,
  TaskView,
} from '../../shared/validation/Board';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The board's move engine (modules/board/moves.ts, write.ts, tasks.ts) and its trigger sweep
 * (triggers.ts, driven one pass at a time with the time passed in) called through the module,
 * over the real migrations and a real database. High tier: a wrong move, gate or cycle ships a
 * board that lies about what may start, so the edges are tables, one named test per case. The
 * endpoints are tested through HTTP in board-http.test.ts. Run with the compose stack up: see
 * harness.ts.
 */

type Board = typeof import('../modules/board/moves') & typeof import('../modules/board/tasks');

let h: Harness;
let board: Board;
let setGate: (gate: DependencyGate) => Promise<void>;
let published: Array<RowUpdatedMessage> = [];

beforeAll(async () => {
  h = await startHarness();
  const moves = await import('../modules/board/moves');
  const tasks = await import('../modules/board/tasks');
  board = { ...moves, ...tasks };
  const { updateHubSettings } = await import('../modules/settings/hubSettings');
  setGate = async (gate) => {
    await updateHubSettings({ taskDependencyGate: gate });
  };
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  setRowUpdatePublisher((_user, message) => {
    if (message.type === 'rowUpdated') published.push(message);
  });
});

afterAll(async () => {
  await h.stop();
});

const owner = { kind: 'owner' } as const;

const card = async (
  user: number,
  fields: Partial<Parameters<Board['createTask']>[2]> = {},
): Promise<TaskView> => board.createTask(user, owner, { title: 'card', ...fields });

// A card written at any status with one insert, for the tests whose subject is not the move into
// that status. Blocked is not seedable this way: the database requires the fields a move to it sets.
const seeded = async (
  user: number,
  status: Exclude<TaskStatus, 'blocked'>,
  fields: { projectId?: number } = {},
): Promise<TaskView> => {
  const { default: Task } = await import('../database/models/Task');
  const row = await Task.create({ userId: user, title: 'card', status, ...fields });
  const { viewOfTask } = await import('../modules/board/views');
  return viewOfTask(user, row);
};

// An owner move; a move to blocked carries the reason it needs.
const put = async (user: number, id: number, to: TaskStatus, version?: number): Promise<TaskView> =>
  board.moveTask(user, owner, id, {
    to,
    ...(to === 'blocked' ? { reason: 'waiting' } : {}),
    ...(version === undefined ? {} : { version }),
  });

const taskRows = (kind: string): Array<TaskView> =>
  published.flatMap((message) => (message.kind === 'task' && kind === 'task' ? [message.row] : []));

describe('who a card moved into blocked waits on', () => {
  const eventsOf = async (
    taskId: number,
  ): Promise<Array<{ toStatus: string; blockedBy: string | null }>> => {
    const { default: TaskEvent } = await import('../database/models/TaskEvent');
    const rows = await TaskEvent.findAll({ where: { taskId }, order: [['id', 'ASC']] });
    return rows.map((row) => ({ toStatus: row.toStatus, blockedBy: row.blockedBy }));
  };

  // Bug caught: a move into blocked whose history line does not say who the card waits on (so the
  // owner's waiting count has to guess), or a line for any other move that carries one.
  test('every move into blocked records blockedBy on its history line, and no other line does', async () => {
    const user = await h.newUser();
    const lead = await seeded(user, 'inProgress');
    await board.moveTask(user, owner, lead.id, { to: 'blocked', reason: 'stuck' });
    await put(user, lead.id, 'inProgress');
    await board.moveTask(user, owner, lead.id, {
      to: 'blocked',
      reason: 'needs Chief',
      blockedBy: 'patrick',
    });
    await board.moveTask(user, owner, lead.id, { to: 'inProgress', decision: 'approved' });
    expect(await eventsOf(lead.id)).toEqual([
      { toStatus: 'blocked', blockedBy: 'lead' },
      { toStatus: 'inProgress', blockedBy: null },
      { toStatus: 'blocked', blockedBy: 'patrick' },
      { toStatus: 'inProgress', blockedBy: null },
    ]);
  });
});

describe('the dependency gate on queued to inProgress', () => {
  // Bug caught: a card starting while a dependency is short of the gate, a card refused when its
  // dependency is at or past the gate, or a status outside the flow (blocked, parked, cancelled)
  // counted as satisfying a dependency.
  test.each<[DependencyGate, TaskStatus, boolean]>([
    ['done', 'inReview', false],
    ['done', 'done', true],
    ['done', 'cancelled', false],
    ['done', 'blocked', false],
    ['inReview', 'needsReview', false],
    ['inReview', 'inReview', true],
    ['inReview', 'done', true],
    ['needsReview', 'inProgress', false],
    ['needsReview', 'needsReview', true],
    ['needsReview', 'inReview', true],
    ['needsReview', 'parked', false],
  ])('gate %s with the dependency at %s: starts is %p', async (gate, dependencyStatus, starts) => {
    const user = await h.newUser();
    await setGate(gate);
    const dependency =
      dependencyStatus === 'blocked'
        ? await put(user, (await card(user)).id, dependencyStatus)
        : await seeded(user, dependencyStatus);
    const dependent = await card(user, { status: 'queued', dependsOn: [dependency.id] });
    const start = put(user, dependent.id, 'inProgress');
    if (starts) {
      expect((await start).status).toBe('inProgress');
    } else {
      await expect(start).rejects.toMatchObject({
        kind: 'conflict',
        current: { id: dependent.id, status: 'queued' },
      });
    }
    await setGate('done');
  });
});

describe('the dependency gate on every move into inProgress', () => {
  // Bug caught: the gate checking only queued to inProgress, so the owner's backlog start or an
  // unblock puts a card in progress while a dependency is short (and a blocked card with a short
  // dependency walks back in).
  test.each<[string, TaskStatus]>([
    ['the owner starts a backlog card', 'backlog'],
    ['an unblock', 'blocked'],
    ['a move back from needsReview', 'needsReview'],
  ])('%s while a dependency is short is refused', async (_name, from) => {
    const user = await h.newUser();
    const dependency = await card(user);
    const dependent = await card(user, { dependsOn: [dependency.id] });
    if (from !== 'backlog') await put(user, dependent.id, from);
    await expect(put(user, dependent.id, 'inProgress')).rejects.toMatchObject({
      kind: 'conflict',
      current: { id: dependent.id, status: from },
    });
  });
});

describe('version and refused moves', () => {
  // Bug caught: a stale write overwriting a newer one, a 409 that does not carry the row the client
  // needs, a refused move that still wrote a history line or bumped the version, a blocked card
  // with no reason, a move to the status the card is in.
  test.each<[string, (user: number, task: TaskView) => Promise<unknown>, string]>([
    [
      'a stale version',
      async (user, task) => put(user, task.id, 'queued', task.version - 1),
      'conflict',
    ],
    ['the status it is in', async (user, task) => put(user, task.id, task.status), 'conflict'],
    [
      'blocked with no reason',
      async (user, task) => board.moveTask(user, owner, task.id, { to: 'blocked' }),
      'invalid',
    ],
    [
      'blocked with a blank reason',
      async (user, task) => board.moveTask(user, owner, task.id, { to: 'blocked', reason: '  ' }),
      'invalid',
    ],
  ])('%s is refused', async (_name, attempt, kind) => {
    const user = await h.newUser();
    const first = await card(user);
    const task = await put(user, first.id, 'queued');
    published = [];
    await expect(attempt(user, task)).rejects.toMatchObject({ kind });
    const after = await h.api(user, 'GET', `/api/v1/tasks/${task.id}/history`);
    expect(after.json).toHaveLength(2);
    expect(published).toEqual([]);
  });

  // Bug caught: the 409 current row being the stale one.
  test('a refused version carries the current row', async () => {
    const user = await h.newUser();
    const created = await card(user);
    const queued = await put(user, created.id, 'queued', created.version);
    await expect(put(user, created.id, 'backlog', created.version)).rejects.toMatchObject({
      kind: 'conflict',
      current: { status: 'queued', version: queued.version },
    });
  });

  // Bug caught: a successful move not bumping the version.
  test('a good move bumps the version', async () => {
    const user = await h.newUser();
    const created = await card(user);
    const queued = await put(user, created.id, 'queued', created.version);
    expect(queued.version).toBe(created.version + 1);
  });

  // Bug caught: blockedBy always 'patrick'.
  test('blocked is by the lead unless the move says patrick', async () => {
    const user = await h.newUser();
    const byLead = await put(user, (await card(user)).id, 'blocked');
    expect([byLead.blockedBy, byLead.blockedReason]).toEqual(['lead', 'waiting']);
  });

  // Bug caught: blockedBy always 'lead'.
  test('a move that says patrick blocks the card on patrick', async () => {
    const user = await h.newUser();
    const byPatrick = await board.moveTask(user, owner, (await card(user)).id, {
      to: 'blocked',
      reason: 'needs a ruling',
      blockedBy: 'patrick',
    });
    expect(byPatrick.blockedBy).toBe('patrick');
  });

  // Bug caught: a block leaving its fields behind when the card moves on.
  test('a block clears its fields when the card leaves blocked', async () => {
    const user = await h.newUser();
    const blocked = await put(user, (await card(user)).id, 'blocked');
    const out = await put(user, blocked.id, 'queued');
    expect([out.blockedBy, out.blockedReason]).toEqual([null, null]);
  });
});

describe('the owner’s decision on a card waiting on Patrick', () => {
  const waiting = async (user: number): Promise<TaskView> => {
    const task = await card(user);
    return board.moveTask(user, owner, task.id, {
      to: 'blocked',
      reason: 'Order the Noctua fan, $34',
      blockedBy: 'patrick',
    });
  };

  // Medium tier. Bug caught: a waiting card released with no answer (the asker is woken with
  // nothing to act on), a decision slipped onto an ordinary move, or a rejection that tells the
  // asker nothing.
  type Attempt = {
    to: TaskStatus;
    decision?: 'approved' | 'rejected';
    reason?: string;
    says: string;
  };
  test.each<[string, Attempt]>([
    [
      'no decision on the release',
      { to: 'inProgress', says: 'waiting on the owner needs a decision' },
    ],
    ['a rejection with no note', { to: 'inProgress', decision: 'rejected', says: 'needs a note' }],
    [
      'a rejection with a blank note',
      { to: 'inProgress', decision: 'rejected', reason: '  ', says: 'needs a note' },
    ],
    [
      'a decision on a move to cancelled',
      { to: 'cancelled', decision: 'approved', says: 'waiting on the owner, and only on its move' },
    ],
  ])('%s is refused', async (_name, { says, ...attempt }) => {
    const user = await h.newUser();
    const task = await waiting(user);
    await expect(board.moveTask(user, owner, task.id, attempt)).rejects.toMatchObject({
      kind: 'invalid',
      message: expect.stringContaining(says),
    });
  });

  test('a decision on an ordinary move is refused', async () => {
    const user = await h.newUser();
    const task = await card(user);
    await expect(
      board.moveTask(user, owner, task.id, { to: 'queued', decision: 'approved' }),
    ).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('on the owner') });
  });

  const lastNote = async (user: number, id: number): Promise<string | null | undefined> => {
    const history = await h.api(user, 'GET', `/api/v1/tasks/${id}/history`);
    return (history.json as Array<{ note: string | null }>).at(-1)?.note;
  };

  // Bug caught: an approval that does not release the card, or leaves no Approved note.
  test('approved releases the card and the history note is Approved', async () => {
    const user = await h.newUser();
    const approved = await waiting(user);
    const out = await board.moveTask(user, owner, approved.id, {
      to: 'inProgress',
      decision: 'approved',
    });
    expect(out.status).toBe('inProgress');
    expect(await lastNote(user, approved.id)).toBe('Approved');
  });

  // Bug caught: a rejection dropping the owner's note from the history.
  test('rejected keeps the note in the history', async () => {
    const user = await h.newUser();
    const rejected = await waiting(user);
    await board.moveTask(user, owner, rejected.id, {
      to: 'inProgress',
      decision: 'rejected',
      reason: 'too loud',
    });
    expect(await lastNote(user, rejected.id)).toBe('Rejected: too loud');
  });
});

describe('dependency cycles', () => {
  // Bug caught: a cycle accepted (the board would hold two cards that can never start), directly,
  // through a chain, or through the card itself; or a legitimate diamond refused.
  test.each<[string, boolean]>([
    ['itself', true],
    ['the card that depends on it', true],
    ['the end of a chain that depends on it', true],
    ['a card another card also depends on (a diamond)', false],
  ])('depending on %s is refused: %p', async (name, refused) => {
    const user = await h.newUser();
    const c = await card(user);
    const b = await card(user, { dependsOn: [c.id] });
    const a = await card(user, { dependsOn: [b.id] });
    const diamond = await card(user, { dependsOn: [c.id] });
    const attempt = {
      itself: () => board.updateTask(user, c.id, { version: c.version, dependsOn: [c.id] }),
      'the card that depends on it': () =>
        board.updateTask(user, c.id, { version: c.version, dependsOn: [b.id] }),
      'the end of a chain that depends on it': () =>
        board.updateTask(user, c.id, { version: c.version, dependsOn: [a.id] }),
      'a card another card also depends on (a diamond)': () =>
        board.updateTask(user, a.id, { version: a.version, dependsOn: [b.id, diamond.id] }),
    }[name];
    if (attempt === undefined) throw new Error(`no attempt for ${name}`);
    if (refused) {
      await expect(attempt()).rejects.toMatchObject({ kind: 'conflict', current: { id: c.id } });
    } else {
      expect((await attempt()).dependsOn).toEqual([b.id, diamond.id]);
    }
  });
});

describe('the parked cardDone trigger', () => {
  const parkedOn = async (user: number, waitedOn: number): Promise<TaskView> => {
    const parked = await put(user, (await card(user)).id, 'parked');
    return board.updateTask(user, parked.id, {
      version: parked.version,
      trigger: { kind: 'cardDone', taskId: waitedOn },
    });
  };

  // Bug caught: the trigger firing on any status but done, not firing on done, or the fired card
  // not landing in backlog marked fired.
  test.each<[TaskStatus, boolean]>([
    ['inReview', false],
    ['cancelled', false],
    ['done', true],
  ])('the card reaching %s fires the trigger: %p', async (to, fires) => {
    const user = await h.newUser();
    const waitedOn = await card(user);
    const parked = await parkedOn(user, waitedOn.id);
    await put(user, waitedOn.id, to);
    const rows = await h.api(user, 'GET', '/api/v1/board');
    const after = (rows.json.tasks as Array<TaskView>).find((task) => task.id === parked.id);
    if (!fires) {
      expect(after).toMatchObject({ status: 'parked', triggerFiredAt: null });
      return;
    }
    expect(after).toMatchObject({ status: 'backlog', version: parked.version + 1 });
    expect(after?.triggerFiredAt).not.toBeNull();
  });

  // Bug caught: the fired card's change never published to the clients.
  test('a fired trigger publishes the waited-on card and the fired card', async () => {
    const user = await h.newUser();
    const waitedOn = await card(user);
    const parked = await parkedOn(user, waitedOn.id);
    published = [];
    await put(user, waitedOn.id, 'done');
    expect(
      taskRows('task')
        .map((row) => row.id)
        .sort(),
    ).toEqual([waitedOn.id, parked.id].sort());
  });

  // Bug caught: the fired card left without a history line by the hub.
  test('a fired trigger leaves a hub history line on the fired card', async () => {
    const user = await h.newUser();
    const waitedOn = await card(user);
    const parked = await parkedOn(user, waitedOn.id);
    await put(user, waitedOn.id, 'done');
    const history = await h.api(user, 'GET', `/api/v1/tasks/${parked.id}/history`);
    expect(history.json.at(-1)).toMatchObject({
      fromStatus: 'parked',
      toStatus: 'backlog',
      actorKind: 'hub',
      actorName: 'Hub',
    });
  });

  // Bug caught: a trigger set on a card that is already done never firing (nothing will move that
  // card to done again), so the parked card waits forever.
  test('a trigger on a card that is already done fires as it is set', async () => {
    const user = await h.newUser();
    const waitedOn = await put(user, (await card(user)).id, 'done');
    const parked = await parkedOn(user, waitedOn.id);
    expect(parked).toMatchObject({ status: 'backlog' });
    expect(parked.triggerFiredAt).not.toBeNull();
    const history = await h.api(user, 'GET', `/api/v1/tasks/${parked.id}/history`);
    expect(history.json.at(-1)).toMatchObject({ toStatus: 'backlog', actorKind: 'hub' });
  });

  // Bug caught: the same trigger firing again when its card is reopened and finished a second time.
  test('a fired trigger does not fire again', async () => {
    const user = await h.newUser();
    const waitedOn = await card(user);
    const parked = await parkedOn(user, waitedOn.id);
    await put(user, waitedOn.id, 'done');
    const reparked = await put(user, parked.id, 'parked');
    expect(reparked.triggerFiredAt).toBeNull();
    await put(user, waitedOn.id, 'inReview');
    await put(user, waitedOn.id, 'done');
    expect((await put(user, parked.id, 'parked')).status).toBe('parked');
  });
});

describe('the dependency-drop flag', () => {
  // A dependent at `status` whose dependency, done, then fell back to inReview.
  const dropped = async (
    status: TaskStatus,
  ): Promise<{ user: number; dependency: TaskView; dependent: TaskView }> => {
    const user = await h.newUser();
    const dependency = await card(user);
    await put(user, dependency.id, 'done');
    const dependent = await card(user, { status: 'queued', dependsOn: [dependency.id] });
    if (status === 'inProgress') await put(user, dependent.id, 'inProgress');
    published = [];
    await put(user, dependency.id, 'inReview');
    return { user, dependency, dependent };
  };

  const dependentOf = async (user: number, id: number): Promise<TaskView | undefined> => {
    const rows = await h.api(user, 'GET', '/api/v1/board');
    return (rows.json.tasks as Array<TaskView>).find((task) => task.id === id);
  };

  // Bug caught: a card that already started not flagged when its dependency falls back below the
  // gate, a card that has not started flagged, or the flag moving the card.
  test.each<[TaskStatus, boolean]>([
    ['inProgress', true],
    ['queued', false],
  ])('a dependent at %s is flagged when its dependency falls back: %p', async (status, flagged) => {
    const { user, dependent } = await dropped(status);
    expect(await dependentOf(user, dependent.id)).toMatchObject({
      status,
      dependencyFlag: flagged,
    });
  });

  // Bug caught: the flagged card's change not published.
  test.each<[TaskStatus, boolean]>([
    ['inProgress', true],
    ['queued', false],
  ])(
    'a dependent at %s is published when its dependency falls back: %p',
    async (status, flagged) => {
      const { dependent } = await dropped(status);
      expect(taskRows('task').some((row) => row.id === dependent.id)).toBe(flagged);
    },
  );

  // Bug caught: the flag left on after the dependency is back at the gate.
  test('the flag clears when the dependency is back at the gate', async () => {
    const { user, dependency, dependent } = await dropped('inProgress');
    await put(user, dependency.id, 'done');
    expect((await dependentOf(user, dependent.id))?.dependencyFlag).toBe(false);
  });
});

describe('a planned card waiting on its dependencies', () => {
  // A card a plan committed, in the backlog, depending on two cards; queueWhenReady set as the
  // planning commit sets it (tasks.ts linkPlannedTask).
  const planned = async (): Promise<{
    user: number;
    first: TaskView;
    second: TaskView;
    id: number;
  }> => {
    await setGate('done');
    const user = await h.newUser();
    const first = await card(user);
    const second = await card(user);
    const waiting = await card(user);
    const { inBoardTransaction, lockTask } = await import('../modules/board/write');
    await inBoardTransaction(user, async (write) =>
      board.linkPlannedTask(write, await lockTask(write, waiting.id), [first.id, second.id]),
    );
    return { user, first, second, id: waiting.id };
  };

  const historyOf = async (id: number) => {
    const { default: TaskEvent } = await import('../database/models/TaskEvent');
    return (await TaskEvent.findOne({ where: { taskId: id }, order: [['id', 'DESC']] }))?.toJSON();
  };

  const rowOf = async (id: number) => {
    const { default: Task } = await import('../database/models/Task');
    return Task.findByPk(id);
  };

  const statusOf = async (id: number): Promise<TaskStatus | undefined> => (await rowOf(id))?.status;

  // Bug caught: a planned card left in the backlog for good once its dependencies are done, so the
  // plan stalls; one queued while a dependency is still short of the gate, so it starts early.
  test('the hub queues it when the last of its dependencies reaches the gate', async () => {
    const { user, first, second, id } = await planned();
    await put(user, first.id, 'done');
    expect(await statusOf(id)).toBe('backlog');
    await put(user, second.id, 'done');
    expect(await statusOf(id)).toBe('queued');
    expect(await historyOf(id)).toMatchObject({
      fromStatus: 'backlog',
      toStatus: 'queued',
      actorKind: 'hub',
      note: `Card #${second.id}, the last card it waited on, reached done`,
    });
  });

  // Bug caught: the hub queueing a card someone has since decided about (parked, then put back in
  // the backlog by hand).
  test('a card someone moved is left where they put it', async () => {
    const { user, first, second, id } = await planned();
    await put(user, id, 'parked');
    await put(user, id, 'backlog');
    await put(user, first.id, 'done');
    await put(user, second.id, 'done');
    expect(await statusOf(id)).toBe('backlog');
  });

  // Bug caught: a dependency edit that leaves nothing to wait on stranding the card in the backlog,
  // since no dependency will reach the gate again to queue it.
  test('an edit that leaves it waiting on nothing queues it', async () => {
    const { user, first, id } = await planned();
    await put(user, first.id, 'done');
    await board.updateTask(user, id, {
      version: (await rowOf(id))?.version ?? 0,
      dependsOn: [first.id],
    });
    expect(await statusOf(id)).toBe('queued');
  });
});

describe('date and file-change triggers', () => {
  type Triggers = typeof import('../modules/board/triggers');
  let triggers: Triggers;
  let saveProject: (typeof import('../modules/projects/projects'))['saveProject'];
  let Project: (typeof import('../database/models/Project'))['default'];

  beforeAll(async () => {
    triggers = await import('../modules/board/triggers');
    ({ saveProject } = await import('../modules/projects/projects'));
    ({ default: Project } = await import('../database/models/Project'));
  });

  // created parked: the owner's move to parked is not what these tests are about
  const parkedCard = async (user: number, projectId?: number): Promise<TaskView> =>
    seeded(user, 'parked', projectId === undefined ? {} : { projectId });

  const arm = async (user: number, task: TaskView, trigger: TaskTrigger): Promise<TaskView> =>
    board.updateTask(user, task.id, { version: task.version, trigger });

  // A parked card in a fresh project whose default branch already has a commit touching
  // src/old.ts, and a way to land more commits there (as git_merge would).
  const inWorkspace = async (): Promise<{
    user: number;
    task: TaskView;
    land: (files: Record<string, string>) => Promise<void>;
  }> => {
    const { repoPath } = await import('../modules/worktrees/paths');
    const user = await h.newUser();
    const project = await saveProject(user, { name: 'P' });
    const land = async (files: Record<string, string>): Promise<void> =>
      commitToBranch(repoPath(project.id), 'main', files);
    await land({ 'src/old.ts': 'old' });
    return { user, task: await parkedCard(user, project.id), land };
  };

  const statusOf = async (user: number, id: number): Promise<TaskView | undefined> => {
    const rows = await h.api(user, 'GET', '/api/v1/board');
    return (rows.json.tasks as Array<TaskView>).find((task) => task.id === id);
  };

  // Bug caught: a past time waiting for a sweep (or never firing), or a future time firing as it is
  // set or on a sweep before it comes.
  test('a date already past fires as it is set', async () => {
    const user = await h.newUser();
    const fired = await arm(user, await parkedCard(user), {
      kind: 'date',
      at: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(fired).toMatchObject({ status: 'backlog', triggerKind: 'date' });
    expect(fired.triggerFiredAt).not.toBeNull();
  });

  // Bug caught: a future date firing before its time, not firing on the first sweep after it, or
  // firing without the hub's history line and the published row every trigger leaves.
  test('a future date fires on the first sweep after its time, not before', async () => {
    const user = await h.newUser();
    const at = new Date(Date.now() + 3_600_000);
    const task = await arm(user, await parkedCard(user), { kind: 'date', at: at.toISOString() });
    expect(task).toMatchObject({ status: 'parked', triggerAt: at.toISOString() });
    await triggers.runTriggerSweep(new Date(at.getTime() - 1));
    expect((await statusOf(user, task.id))?.status).toBe('parked');
    published = [];
    await triggers.runTriggerSweep(at);
    expect(await statusOf(user, task.id)).toMatchObject({ status: 'backlog' });
    expect(taskRows('task').some((row) => row.id === task.id)).toBe(true);
    const history = await h.api(user, 'GET', `/api/v1/tasks/${task.id}/history`);
    expect(history.json.at(-1)).toMatchObject({ toStatus: 'backlog', actorKind: 'hub' });
  });

  // Bug caught: parking a card whose date trigger fired re-arming the spent trigger, so it bounces
  // straight back to backlog on the next sweep.
  test('parking a card again clears its spent date trigger', async () => {
    const user = await h.newUser();
    const fired = await arm(user, await parkedCard(user), {
      kind: 'date',
      at: new Date(Date.now() - 1).toISOString(),
    });
    const reparked = await put(user, fired.id, 'parked');
    expect(reparked).toMatchObject({ triggerKind: null, triggerAt: null, triggerFiredAt: null });
  });

  // Bug caught: a file trigger firing on a commit from before it was set, on a commit that touches
  // nothing it watches, or not firing on one that does.
  test('a file trigger fires only on a later commit touching its path', async () => {
    const { user, task, land } = await inWorkspace();
    const armed = await arm(user, task, { kind: 'fileChange', path: 'src' });
    expect(armed).toMatchObject({ status: 'parked', triggerPath: 'src' });
    await triggers.fireFileTriggers();
    expect((await statusOf(user, task.id))?.status).toBe('parked');
    await land({ 'docs/readme.md': 'docs' });
    await triggers.fireFileTriggers();
    expect((await statusOf(user, task.id))?.status).toBe('parked');
    await land({ 'src/new.ts': 'new' });
    await triggers.fireFileTriggers();
    expect(await statusOf(user, task.id)).toMatchObject({ status: 'backlog' });
    const history = await h.api(user, 'GET', `/api/v1/tasks/${task.id}/history`);
    expect(history.json.at(-1)).toMatchObject({
      note: 'A commit on the default branch changed src/new.ts',
    });
  });

  // Bug caught: a file trigger waiting for a 30 s timer after the commit that matches it landed. The
  // hub's refresh of the project's default branch (the event every landing ends in) fires it, and
  // no sweep is run here.
  test('a commit landing on the default branch fires its file trigger with no sweep', async () => {
    const { user, task, land } = await inWorkspace();
    triggers.watchFileTriggers();
    const armed = await arm(user, task, { kind: 'fileChange', path: 'src' });
    await land({ 'src/landed.ts': 'landed' });
    const { refreshShared } = await import('../modules/worktrees/shared');
    const { repoProjectOf } = await import('../modules/worktrees/project');
    await refreshShared(await repoProjectOf(user, armed.projectId ?? 0));
    for (let tries = 0; (await statusOf(user, task.id))?.status !== 'backlog'; tries += 1) {
      if (tries > 500) throw new Error('the file trigger did not fire on the refresh event');
      await Bun.sleep(10);
    }
    const history = await h.api(user, 'GET', `/api/v1/tasks/${task.id}/history`);
    expect(history.json.at(-1)).toMatchObject({
      note: 'A commit on the default branch changed src/landed.ts',
    });
  });

  // Bug caught: one workspace that cannot be read throwing out of the sweep or stopping the other
  // projects' triggers from firing.
  test('a workspace that cannot be read does not stop the sweep', async () => {
    const broken = await inWorkspace();
    await arm(broken.user, broken.task, { kind: 'fileChange', path: 'src' });
    await broken.land({ 'src/x.ts': 'x' });
    const { default: Task } = await import('../database/models/Task');
    await Task.update({ triggerSinceSha: 'b'.repeat(40) }, { where: { id: broken.task.id } });
    const good = await inWorkspace();
    await arm(good.user, good.task, { kind: 'fileChange', path: 'src' });
    await good.land({ 'src/y.ts': 'y' });
    await triggers.fireFileTriggers();
    expect((await statusOf(broken.user, broken.task.id))?.status).toBe('parked');
    expect((await statusOf(good.user, good.task.id))?.status).toBe('backlog');
  });

  // Bug caught: one card that fails to fire (here a database trigger refuses its write, as a card
  // deleted mid-pass would fail) stopping the sweep before the project's other matching cards.
  test("a card that fails to fire does not starve its project's other cards", async () => {
    const { sequelize } = await import('../database/models');
    const made = await inWorkspace();
    const failing = await arm(made.user, made.task, { kind: 'fileChange', path: 'src' });
    const other = await arm(made.user, await parkedCard(made.user, failing.projectId ?? 0), {
      kind: 'fileChange',
      path: 'src',
    });
    await made.land({ 'src/z.ts': 'z' });
    const name = `refuse_card_${failing.id}`;
    await sequelize.query(
      `CREATE FUNCTION ${name}() RETURNS trigger AS $$
         BEGIN RAISE EXCEPTION 'refused'; END $$ LANGUAGE plpgsql;
       CREATE TRIGGER ${name} BEFORE UPDATE ON "tasks"
         FOR EACH ROW WHEN (OLD."id" = ${failing.id}) EXECUTE FUNCTION ${name}();`,
    );
    try {
      await triggers.fireFileTriggers();
    } finally {
      await sequelize.query(`DROP TRIGGER ${name} ON "tasks"; DROP FUNCTION ${name}();`);
    }
    expect((await statusOf(made.user, failing.id))?.status).toBe('parked');
    expect((await statusOf(made.user, other.id))?.status).toBe('backlog');
  });

  // Bug caught: a file trigger set on a card with no project or a workspace that is not ready
  // (which no sweep could ever read), on a project not converted to the hub's layout (whose only
  // repository is one an agent wrote, which the hub must not read), or a project change leaving
  // the trigger on the old project's sha.
  test.each<[string]>([
    ['no project'],
    ['a clone still running'],
    ['a project not on the hub layout'],
    ['a project change'],
  ])('a file trigger with %s is refused', async (name) => {
    const user = await h.newUser();
    if (name === 'no project') {
      await expect(
        arm(user, await parkedCard(user), { kind: 'fileChange', path: 'src' }),
      ).rejects.toMatchObject({ kind: 'invalid' });
      return;
    }
    if (name === 'a project not on the hub layout') {
      const old = await h.newProject(user, 'Old');
      await expect(
        arm(user, await parkedCard(user, old), { kind: 'fileChange', path: 'src' }),
      ).rejects.toMatchObject({ kind: 'invalid' });
      return;
    }
    if (name === 'a clone still running') {
      const cloning = await Project.create({
        userId: user,
        name: 'Cloning',
        workspacePath: join(h.workspaceRoot, crypto.randomUUID()),
        status: 'cloning',
      });
      await expect(
        arm(user, await parkedCard(user, cloning.id), { kind: 'fileChange', path: 'src' }),
      ).rejects.toMatchObject({ kind: 'invalid' });
      return;
    }
    const made = await inWorkspace();
    const task = await arm(made.user, made.task, { kind: 'fileChange', path: 'src' });
    const other = await saveProject(made.user, { name: 'Q' });
    await expect(
      board.updateTask(made.user, task.id, { version: task.version, projectId: other.id }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });
});

describe('notePath', () => {
  // Bug caught: a file name from a commit reaching a history line (and the watchers' wake message)
  // with control characters that rewrite a terminal or a log, or at any length.
  test.each<[string, string, string]>([
    ['a plain name', 'src/a.ts', 'src/a.ts'],
    ['control characters', 'src/\u001b[2Ja\r\nb\u0000.ts', 'src/[2Jab.ts'],
    ['a long name', `${'x'.repeat(250)}`, `${'x'.repeat(200)}…`],
  ])('%s', async (_name, path, shown) => {
    const { notePath } = await import('../modules/board/triggers');
    expect(notePath(path)).toBe(shown);
  });
});

describe('pathMatches', () => {
  // Bug caught: a folder path not matching what is under it, a path matching a sibling that only
  // shares its prefix, a glob crossing a folder it should not, or a trailing slash changing the
  // meaning. High tier: a wrong match fires a card early or never.
  test.each<[string, string, boolean]>([
    ['src/a.ts', 'src/a.ts', true],
    ['src', 'src/a/b.ts', true],
    ['src/', 'src/a.ts', true],
    ['src', 'srcx/a.ts', false],
    ['src/a.ts', 'src/a.tsx', false],
    ['a.ts', 'lib/a.ts', false],
    ['src/*.ts', 'src/a.ts', true],
    ['src/*.ts', 'src/d/a.ts', false],
    ['*.md', 'docs/a.md', false],
    ['**/*.md', 'docs/deep/a.md', true],
    ['docs/*', 'docs/deep/a.md', true],
    ['--output=x', '--output=x', true],
  ])('%s against %s: %p', async (pattern, path, matches) => {
    const { pathMatches } = await import('../modules/board/triggers');
    expect(pathMatches(pattern, path)).toBe(matches);
  });
});
