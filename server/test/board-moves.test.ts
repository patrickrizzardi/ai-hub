import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RowUpdatedMessage } from '../../shared/validation/RowUpdated';
import type { DependencyGate, TaskStatus, TaskView } from '../../shared/validation/Board';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The board's move engine (modules/board/moves.ts, write.ts, tasks.ts) called through the module,
 * over the real migrations and a real database. High tier: a wrong move, gate or cycle ships a
 * board that lies about what may start, so the edges are tables, one named test per case. The
 * endpoints are tested through HTTP in board-http.test.ts. Run with the compose stack up: see
 * harness.ts. The setup hooks carry the timeouts every harness file's do (the migrations take longer
 * than the 1 second limit); running-checks.md says those wait on Patrick's review.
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
}, 120_000);

afterAll(async () => {
  await h.stop();
}, 60_000);

const owner = { kind: 'owner' } as const;

const card = async (
  user: number,
  fields: Partial<Parameters<Board['createTask']>[2]> = {},
): Promise<TaskView> => board.createTask(user, owner, { title: 'card', ...fields });

// An owner move; a move to blocked carries the reason it needs.
const put = async (user: number, id: number, to: TaskStatus, version?: number): Promise<TaskView> =>
  board.moveTask(user, owner, id, {
    to,
    ...(to === 'blocked' ? { reason: 'waiting' } : {}),
    ...(version === undefined ? {} : { version }),
  });

const taskRows = (kind: string): Array<TaskView> =>
  published.flatMap((message) => (message.kind === 'task' && kind === 'task' ? [message.row] : []));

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
    const dependency = await card(user);
    await put(user, dependency.id, dependencyStatus);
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
  };
  test.each<[string, Attempt]>([
    ['no decision on the release', { to: 'inProgress' }],
    ['a rejection with no note', { to: 'inProgress', decision: 'rejected' }],
    ['a rejection with a blank note', { to: 'inProgress', decision: 'rejected', reason: '  ' }],
    ['a decision on a move to cancelled', { to: 'cancelled', decision: 'approved' }],
  ])('%s is refused', async (_name, attempt) => {
    const user = await h.newUser();
    const task = await waiting(user);
    await expect(board.moveTask(user, owner, task.id, attempt)).rejects.toMatchObject({
      kind: 'invalid',
    });
  });

  test('a decision on an ordinary move is refused', async () => {
    const user = await h.newUser();
    const task = await card(user);
    await expect(
      board.moveTask(user, owner, task.id, { to: 'queued', decision: 'approved' }),
    ).rejects.toMatchObject({ kind: 'invalid' });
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
