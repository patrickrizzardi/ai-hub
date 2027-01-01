import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import {
  BoardPlanPageViewSchema,
  BoardViewSchema,
  TaskEventViewSchema,
  TaskTodoViewSchema,
  TaskViewSchema,
} from '../../shared/validation/Board';
import { PlanPlanningViewSchema } from '../../shared/validation/PlanPlanning';
import { PlanReviewsViewSchema } from '../../shared/validation/PlanReview';
import { ErrorResponseSchema } from '../../shared/validation/ErrorResponse';
import { RowUpdatedMessageSchema } from '../../shared/validation/RowUpdated';
import { startHarness } from './harness';
import type { Harness } from './harness';

type TaskView = v.InferOutput<typeof TaskViewSchema>;

let h: Harness;

const api = '/api/v1';

interface Seed {
  boardUser: number;
  projectId: number;
  agentId: number;
  dependencyId: number;
  waitingUser: number;
  owner: number;
  stranger: number;
  ownerTask: number;
  ownerTodo: number;
  ownerPlan: number;
}

interface TreeSeed {
  user: number;
  projectId: number;
  strategic: number;
  child: number;
  card: number;
  leadId: number;
}

const plantTree = async (user: number): Promise<TreeSeed> => {
  const [{ default: Project }, { default: Session }, { default: PlanSession }] = await Promise.all([
    import('../database/models/Project'),
    import('../database/models/Session'),
    import('../database/models/PlanSession'),
  ]);
  const [{ default: PlanAnswer }, { default: TaskVerification }] = await Promise.all([
    import('../database/models/PlanAnswer'),
    import('../database/models/TaskVerification'),
  ]);
  const [project, accountId, leadId, verifierId] = await Promise.all([
    Project.create({ userId: user, name: 'tree', workspacePath: '/t' }),
    h.newAccount(user),
    makeAgent(user, 'Lead'),
    makeAgent(user, 'Checker'),
  ]);
  const strategic = (
    await h.api(user, 'POST', `${api}/plans`, {
      title: 'big',
      projectId: project.id,
      level: 'strategic',
      style: 'okr',
    })
  ).json.id as number;
  const child = (
    await h.api(user, 'POST', `${api}/plans`, {
      title: 'small',
      projectId: project.id,
      parentPlanId: strategic,
      level: 'operational',
      style: 'rapid',
    })
  ).json.id as number;
  const card = (
    await h.api(user, 'POST', `${api}/tasks`, {
      title: 'step one',
      projectId: project.id,
      planId: child,
    })
  ).json.id as number;
  const sessionId = crypto.randomUUID();
  await Promise.all([
    h.api(user, 'POST', `${api}/tasks/${card}/todos`, { text: 'write it' }),
    TaskVerification.bulkCreate([
      {
        userId: user,
        taskId: card,
        round: 1,
        agentId: verifierId,
        lens: 'tests',
        sessionId: crypto.randomUUID(),
        verdict: 'fail',
        findings: ['no test'],
      },
      {
        userId: user,
        taskId: card,
        round: 2,
        agentId: verifierId,
        lens: 'tests',
        sessionId: crypto.randomUUID(),
        verdict: 'pass',
      },
    ]),
    Session.create({ id: sessionId, accountId, userId: user, agentId: leadId }),
  ]);
  const planning = await PlanSession.create({
    userId: user,
    sequence: 'rapid',
    status: 'committed',
    agentId: leadId,
    sessionId,
    planId: child,
  });
  await PlanAnswer.create({
    planSessionId: planning.id,
    userId: user,
    questionKey: 'R5',
    status: 'answered',
    answer: { items: [{ what: 'drops a column', kind: 'data' }], taskId: card, approved: true },
  });
  return { user, projectId: project.id, strategic, child, card, leadId };
};

let seed: Seed;

const makeAgent = async (userId: number, name: string): Promise<number> => {
  const { default: Agent } = await import('../database/models/Agent');
  return (
    await Agent.create({
      userId,
      name,
      definition: '',
      defaultModel: 'haiku',
      defaultEffort: 'low',
      tools: [],
    })
  ).id;
};

const newCard = async (user: number, title = 'card'): Promise<TaskView> =>
  v.parse(TaskViewSchema, (await h.api(user, 'POST', `${api}/tasks`, { title })).json);

const blockOn = async (
  owner: number,
  title: string,
  blockedBy: 'lead' | 'owner',
): Promise<unknown> => {
  const card = await newCard(owner, title);
  return h.api(owner, 'POST', `${api}/tasks/${card.id}/move`, {
    version: card.version,
    to: 'blocked',
    reason: 'needs a call',
    blockedBy,
  });
};

let leadAsker: { agentId: number; name: string };

const leadBlocksOnPatrick = async (user: number): Promise<{ agentId: number; name: string }> => {
  const { default: Session } = await import('../database/models/Session');
  const moves = await import('../modules/board/moves');
  const accountId = await h.newAccount(user);
  const [workerId, leadId] = [await makeAgent(user, 'Worker'), await makeAgent(user, 'Lead')];
  const seat = async (agentId: number): Promise<number> =>
    (await h.api(user, 'POST', `${api}/org/seats`, { agentId })).json.id as number;
  await h.api(user, 'POST', `${api}/org/lines`, {
    fromSeatId: await seat(leadId),
    toSeatId: await seat(workerId),
    kind: 'delegate',
  });
  const sessionId = crypto.randomUUID();
  await Session.create({ id: sessionId, accountId, userId: user, agentId: leadId });
  const made = await h.api(user, 'POST', `${api}/tasks`, {
    title: 'lead ask on patrick',
    assignedAgentId: workerId,
  });
  await h.api(user, 'POST', `${api}/tasks/${made.json.id}/move`, {
    version: made.json.version,
    to: 'inProgress',
  });
  await moves.moveTask(user, { kind: 'agent', agentId: leadId, sessionId }, made.json.id, {
    to: 'blocked',
    reason: 'needs a call',
    blockedBy: 'owner',
  });
  return { agentId: leadId, name: 'Lead' };
};

beforeAll(async () => {
  h = await startHarness({});
  const { default: Project } = await import('../database/models/Project');
  const [boardUser, waitingUser, other, owner, stranger] = await Promise.all([
    h.newUser(),
    h.newUser(),
    h.newUser(),
    h.newUser(),
    h.newUser(),
  ]);
  const [board, , , mine] = await Promise.all([
    (async () => {
      const project = await Project.create({ userId: boardUser, name: 'p', workspacePath: '/w' });
      const agentId = await makeAgent(boardUser, 'Coder');
      const dependency = await newCard(boardUser, 'first');
      await h.api(boardUser, 'POST', `${api}/tasks`, {
        title: 'second',
        projectId: project.id,
        assignedAgentId: agentId,
        dependsOn: [dependency.id],
      });
      await h.api(boardUser, 'POST', `${api}/tasks/${dependency.id}/todos`, { text: 'step' });
      await h.api(boardUser, 'POST', `${api}/plans`, { title: 'plan', projectId: project.id });
      return { project, agentId, dependency };
    })(),
    (async () => {
      await blockOn(waitingUser, 'older ask', 'owner');
      leadAsker = await leadBlocksOnPatrick(waitingUser);
      await blockOn(waitingUser, 'lead ask', 'lead');
      await blockOn(waitingUser, 'newer ask', 'owner');
    })(),
    blockOn(other, 'not mine', 'owner'),
    (async () => {
      const ownerTask = await newCard(owner, 'mine');
      const todo = await h.api(owner, 'POST', `${api}/tasks/${ownerTask.id}/todos`, { text: 't' });
      const plan = await h.api(owner, 'POST', `${api}/plans`, {
        title: 'p',
        projectId: await h.newProject(owner, 'mine'),
      });
      return { ownerTask, todo, plan };
    })(),
  ]);
  seed = {
    boardUser,
    projectId: board.project.id,
    agentId: board.agentId,
    dependencyId: board.dependency.id,
    waitingUser,
    owner,
    stranger,
    ownerTask: mine.ownerTask.id,
    ownerTodo: mine.todo.json.id as number,
    ownerPlan: mine.plan.json.id as number,
  };
});

afterAll(async () => {
  await h.stop();
});

describe('GET /board', () => {
  test("Medium: the global board carries each task with its dependsOn and its agent (catches: the board answering a task without dependsOn or its agent's name)", async () => {
    const parsed = v.parse(
      BoardViewSchema,
      (await h.api(seed.boardUser, 'GET', `${api}/board`)).json,
    );
    expect(parsed.tasks.map((task) => task.title)).toEqual(['first', 'second']);
    expect(parsed.tasks[1]).toMatchObject({
      dependsOn: [seed.dependencyId],
      assignedAgent: { id: seed.agentId, name: 'Coder' },
    });
    expect(parsed.todos).toHaveLength(1);
  });

  test('Medium: a project filter reads that project cards and plans (catches: the project filter mixing projects)', async () => {
    const one = v.parse(
      BoardViewSchema,
      (await h.api(seed.boardUser, 'GET', `${api}/board?project=${seed.projectId}`)).json,
    );
    expect(one.tasks.map((task) => task.title)).toEqual(['second']);
    expect(one.plans).toHaveLength(1);
  });

  test('Medium: the filter none reads only the cards with no project (catches: `none` returning cards that have a project)', async () => {
    const none = v.parse(
      BoardViewSchema,
      (await h.api(seed.boardUser, 'GET', `${api}/board?project=none`)).json,
    );
    expect(none.tasks.map((task) => task.title)).toEqual(['first']);
    expect(none.plans).toEqual([]);
  });

  test('Medium: a project filter that is not a number answers 400 (catches: a malformed project filter reaching the query instead of answering 400)', async () => {
    expect((await h.api(seed.boardUser, 'GET', `${api}/board?project=abc`)).status).toBe(400);
  });
});

describe("the Plan page's reads", () => {
  let tree: TreeSeed;
  beforeAll(async () => {
    tree = await plantTree(await h.newUser());
  });

  test("Medium: a project board carries the plan tree with each card its latest verification round (catches: the project's board losing the plan tree the Plan page draws (a child plan's parent link, a card's plan, its steps) or a card's verifier results, or answering an older round's)", async () => {
    const board = v.parse(
      BoardViewSchema,
      (await h.api(tree.user, 'GET', `${api}/board?project=${tree.projectId}`)).json,
    );
    expect(board.plans.map((plan) => [plan.id, plan.parentPlanId, plan.level])).toEqual([
      [tree.strategic, null, 'strategic'],
      [tree.child, tree.strategic, 'operational'],
    ]);
    expect(board.tasks.map((task) => [task.id, task.planId])).toEqual([[tree.card, tree.child]]);
    expect(board.todos.map((todo) => [todo.taskId, todo.text])).toEqual([[tree.card, 'write it']]);
    expect(board.tasks[0]?.verifications).toMatchObject([
      { round: 2, agentName: 'Checker', lens: 'tests', verdict: 'pass', findings: [] },
    ]);
    const strangers = (await h.api(seed.stranger, 'GET', `${api}/board?project=${tree.projectId}`))
      .json;
    expect(strangers).toEqual({ plans: [], tasks: [], todos: [] });
  });

  test("Medium: a plan view carries its intent and a status rolled up over every plan under it, at any depth, on GET /board and GET /plans/:id (catches: a strategic plan whose grandchild's card is under way still reading not started, or the intent missing from the list)", async () => {
    const user = await h.newUser();
    const project = await h.newProject(user, 'rollup');
    const post = async (path: string, body: object): Promise<number> =>
      (await h.api(user, 'POST', `${api}${path}`, { ...body, projectId: project })).json
        .id as number;
    const strategic = await post('/plans', {
      title: 'big',
      level: 'strategic',
      style: 'okr',
      paragraphs: { intent: '  Know how plans relate  ' },
    });
    const middle = await post('/plans', {
      title: 'middle',
      parentPlanId: strategic,
      level: 'operational',
      style: 'rapid',
    });
    const leaf = await post('/plans', {
      title: 'leaf',
      parentPlanId: middle,
      level: 'operational',
      style: 'rapid',
    });
    const first = await post('/tasks', { title: 'one', planId: leaf });
    const second = await post('/tasks', { title: 'two', planId: leaf });
    const rollupOf = async (id: number): Promise<unknown> => {
      const board = v.parse(BoardViewSchema, (await h.api(user, 'GET', `${api}/board`)).json);
      const page = v.parse(
        BoardPlanPageViewSchema,
        (await h.api(user, 'GET', `${api}/plans/${id}`)).json,
      );
      const listed = board.plans.find((plan) => plan.id === id)?.rollup;
      expect({ ...listed }).toEqual(page.rollup);
      return listed;
    };
    const move = async (id: number, version: number, to: string): Promise<void> => {
      const moved = await h.api(user, 'POST', `${api}/tasks/${id}/move`, {
        version,
        to,
        reason: 'test',
      });
      expect(moved.status).toBe(200);
    };

    const board = v.parse(BoardViewSchema, (await h.api(user, 'GET', `${api}/board`)).json);
    expect(board.plans.map((plan) => [plan.id, plan.intent])).toEqual([
      [strategic, 'Know how plans relate'],
      [middle, null],
      [leaf, null],
    ]);
    expect(await rollupOf(strategic)).toEqual({ state: 'notStarted', cards: 2, cardsDone: 0 });
    await move(first, 1, 'inProgress');
    expect(await rollupOf(strategic)).toEqual({ state: 'doing', cards: 2, cardsDone: 0 });
    await move(first, 2, 'done');
    await move(second, 1, 'cancelled');
    expect(await rollupOf(strategic)).toEqual({ state: 'done', cards: 1, cardsDone: 1 });
    expect(await rollupOf(middle)).toEqual({ state: 'done', cards: 1, cardsDone: 1 });
  });

  test('Medium: a plan planning names its leader and R5 answer, nulls for a hand-made plan, 404 to a stranger (catches: the planning read missing the leader or the R5 items and their approval, failing on a plan made by hand, or answering a stranger)', async () => {
    const [child, strategic, stranger] = await Promise.all([
      h.api(tree.user, 'GET', `${api}/plans/${tree.child}/planning`),
      h.api(tree.user, 'GET', `${api}/plans/${tree.strategic}/planning`),
      h.api(seed.stranger, 'GET', `${api}/plans/${tree.child}/planning`),
    ]);
    expect(v.parse(PlanPlanningViewSchema, child.json)).toEqual({
      leader: { agentId: tree.leadId, name: 'Lead' },
      hardToUndo: {
        items: [{ what: 'drops a column', kind: 'data' }],
        approved: true,
        approvalTaskId: tree.card,
      },
    });
    expect(strategic.json).toEqual({ leader: null, hardToUndo: null });
    expect(stranger.status).toBe(404);
  });
});

describe('GET /board/reviews', () => {
  let user: number;
  let stranger: number;
  let plans: Record<'reviewed' | 'asked' | 'unasked' | 'lessonOnly', number>;
  let unasked: { closedAt: Date };
  beforeAll(async () => {
    const [
      { default: BoardPlan },
      { default: Task },
      { default: Lesson },
      { default: LessonPlan },
    ] = await Promise.all([
      import('../database/models/BoardPlan'),
      import('../database/models/Task'),
      import('../database/models/Lesson'),
      import('../database/models/LessonPlan'),
    ]);
    [user, stranger] = await Promise.all([h.newUser(), h.newUser()]);
    const [agentId, project, theirProject] = await Promise.all([
      makeAgent(user, 'Leader'),
      h.newProject(user, 'reviews'),
      h.newProject(stranger, 'theirs'),
    ]);
    const aar = {
      kind: 'troubled' as const,
      submittedAt: '2026-11-05T16:40:00.000Z',
      submittedByAgentId: agentId,
      answers: { supposed: 'a', happened: 'b', causes: [], sustain: [], improve: [] },
    };
    const made = await BoardPlan.bulkCreate(
      [
        { title: 'reviewed', aar, aarStartedAt: new Date('2026-11-04T18:31:00Z') },
        { title: 'asked', aarStartedAt: new Date('2026-11-07T09:12:00Z') },
        { title: 'unasked' },
        { title: 'lesson only' },
        { title: 'open' },
        { title: 'no cards' },
      ]
        .map((row) => ({ ...row, userId: user, projectId: project }))
        .concat([{ userId: stranger, projectId: theirProject, title: 'strangers' }]),
      { returning: true },
    );
    const idAt = (index: number): number => {
      const id = made[index]?.id;
      if (id === undefined) throw new Error(`no seeded plan ${index}`);
      return id;
    };
    const [reviewed, asked, unaskedPlan, lessonOnly, open, strangers] = [0, 1, 2, 3, 4, 6].map(
      idAt,
    );
    if (
      reviewed === undefined ||
      asked === undefined ||
      unaskedPlan === undefined ||
      lessonOnly === undefined ||
      open === undefined ||
      strangers === undefined
    ) {
      throw new Error('six seeded plans');
    }
    const closedAt = new Date('2026-10-30T12:00:00Z');
    await Task.bulkCreate([
      { userId: user, title: 'r', planId: reviewed, status: 'done' },
      { userId: user, title: 'a1', planId: asked, status: 'done' },
      { userId: user, title: 'a2', planId: asked, status: 'cancelled' },
      {
        userId: user,
        title: 'u1',
        planId: unaskedPlan,
        status: 'done',
        statusChangedAt: new Date('2026-10-29T12:00:00Z'),
      },
      { userId: user, title: 'u2', planId: unaskedPlan, status: 'done', statusChangedAt: closedAt },
      { userId: user, title: 'l', planId: lessonOnly, status: 'inProgress' },
      { userId: user, title: 'o', planId: open, status: 'queued' },
      { userId: stranger, title: 's', planId: strangers, status: 'done' },
    ]);
    const lesson = await Lesson.create({
      userId: user,
      class: 'c',
      cause: 'c',
      appliesWhen: 'a',
      changeTargetKind: 'rule',
      changeTarget: 't',
      endState: 'e',
      writtenByAgentId: agentId,
    });
    await LessonPlan.create({
      lessonId: lesson.id,
      planId: lessonOnly,
      userId: user,
      kind: 'from',
    });
    plans = {
      reviewed,
      asked,
      unasked: unaskedPlan,
      lessonOnly,
    };
    unasked = { closedAt };
  });

  test("Medium: lists the owner's finished, reviewed and lesson-linked plans with their review state (catches: the list leaving out a finished plan, an answered or asked one, or a plan only a lesson links to; listing a plan with an open card and no lesson, or one with no cards; losing the review's kind, time or agent, or when the last card closed; answering another user's plans)", async () => {
    const [mine, strangers] = await Promise.all([
      h.api(user, 'GET', `${api}/board/reviews`),
      h.api(stranger, 'GET', `${api}/board/reviews`),
    ]);
    expect(mine.status).toBe(200);
    const rows = v.parse(PlanReviewsViewSchema, mine.json);
    expect(rows.map((row) => row.id)).toEqual([
      plans.lessonOnly,
      plans.unasked,
      plans.asked,
      plans.reviewed,
    ]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(plans.reviewed)).toMatchObject({
      finished: true,
      aarStartedAt: '2026-11-04T18:31:00.000Z',
      aar: { kind: 'troubled', submittedAt: '2026-11-05T16:40:00.000Z' },
    });
    expect(byId.get(plans.asked)).toMatchObject({
      finished: true,
      aarStartedAt: '2026-11-07T09:12:00.000Z',
      aar: null,
    });
    expect(byId.get(plans.unasked)).toMatchObject({
      finished: true,
      closedAt: unasked.closedAt.toISOString(),
      aarStartedAt: null,
      aar: null,
    });
    expect(byId.get(plans.lessonOnly)).toMatchObject({
      finished: false,
      closedAt: null,
      aar: null,
    });
    const theirs = v.parse(PlanReviewsViewSchema, strangers.json);
    expect(theirs.map((row) => row.title)).toEqual(['strangers']);
  });
});

describe('GET /board/waiting', () => {
  const waitingCards = async (): Promise<Array<TaskView>> => {
    const response = await h.api(seed.waitingUser, 'GET', `${api}/board/waiting`);
    expect(response.status).toBe(200);
    return v.parse(v.array(TaskViewSchema), response.json);
  };
  const waiting = async (): Promise<Array<string>> =>
    (await waitingCards()).map((task) => task.title);

  test("Medium: lists only the owner cards blocked on the owner (catches: listing a card blocked on a lead, or another user's card)", async () => {
    expect((await waiting()).toSorted()).toEqual(['lead ask on patrick', 'newer ask', 'older ask']);
  });

  test('Medium: answers the newest ask first (catches: answering oldest first)', async () => {
    expect(await waiting()).toEqual(['newer ask', 'lead ask on patrick', 'older ask']);
  });

  test('Medium: names who blocked each card: the lead, not the assignee, or the owner (catches: a card a lead blocked on the owner naming its assignee (or nobody) as the one asking, so the Inbox shows the wrong agent)', async () => {
    const actors = Object.fromEntries(
      (await waitingCards()).map((task) => [task.title, task.blockedByActor]),
    );
    expect(actors['lead ask on patrick']).toEqual({
      kind: 'agent',
      agentId: leadAsker.agentId,
      name: leadAsker.name,
    });
    expect(actors['older ask']).toMatchObject({ kind: 'owner', agentId: null });
  });
});

describe('POST /tasks and PATCH /tasks/:id', () => {
  test('Medium: a create answers a backlog card at version 1 and writes one history line (catches: a create that writes no history line)', async () => {
    const user = await h.newUser();
    const created = await h.api(user, 'POST', `${api}/tasks`, {
      title: 'write it',
      links: ['a.md'],
    });
    const task = v.parse(TaskViewSchema, created.json);
    expect(task).toMatchObject({ status: 'backlog', version: 1, links: ['a.md'], dependsOn: [] });
    const history = v.parse(
      v.array(TaskEventViewSchema),
      (await h.api(user, 'GET', `${api}/tasks/${task.id}/history`)).json,
    );
    expect(history).toMatchObject([{ fromStatus: null, toStatus: 'backlog', actorKind: 'owner' }]);
  });

  test('Medium: a PATCH answers the whole card at the next version (catches: a PATCH answering with less than the whole card, or not bumping the version)', async () => {
    const user = await h.newUser();
    const task = await newCard(user);
    const saved = await h.api(user, 'PATCH', `${api}/tasks/${task.id}`, {
      version: 1,
      notes: '# notes',
      exitTest: 'it runs',
    });
    expect(v.parse(TaskViewSchema, saved.json)).toMatchObject({
      title: 'card',
      notes: '# notes',
      exitTest: 'it runs',
      version: 2,
    });
  });

  test('Medium: a PATCH against a stale version answers 409 with the current card (catches: a PATCH that skips the version check, or a 409 body missing `current` or carrying a stale row)', async () => {
    const user = await h.newUser();
    const task = await newCard(user, 'write it');
    await h.api(user, 'PATCH', `${api}/tasks/${task.id}`, { version: 1, notes: 'n' });
    const stale = await h.api(user, 'PATCH', `${api}/tasks/${task.id}`, {
      version: 1,
      title: 'late',
    });
    expect(stale.status).toBe(409);
    const body = v.parse(ErrorResponseSchema, stale.json);
    expect(body.current).toMatchObject({ id: task.id, title: 'write it', version: 2 });
  });

  test.each<[string, boolean, unknown]>([
    ['text on a card that is not parked', false, { kind: 'text', text: 'someday' }],
    ['fileChange on a card with no project', true, { kind: 'fileChange', path: 'src' }],
    ['fileChange with a path out of the repository', true, { kind: 'fileChange', path: '../x' }],
    ['fileChange with an absolute path', true, { kind: 'fileChange', path: '/etc' }],
    ['date with no zone', true, { kind: 'date', at: '2026-11-02T09:00:00' }],
    ['date that does not exist', true, { kind: 'date', at: '2026-02-31T09:00:00Z' }],
  ])(
    'Medium: a trigger of %s answers 400 (catches: a trigger accepted on a card that is not parked, a file trigger on a card with no project (no workspace to read) or with a path that climbs out of the repository, or a date that is not an ISO time with its zone or names a day the calendar lacks (which JavaScript would roll into March))',
    async (_name, parked, trigger) => {
      const user = await h.newUser();
      let task = await newCard(user);
      if (parked) {
        task = (
          await h.api(user, 'POST', `${api}/tasks/${task.id}/move`, { version: 1, to: 'parked' })
        ).json;
      }
      const refused = await h.api(user, 'PATCH', `${api}/tasks/${task.id}`, {
        version: task.version,
        trigger,
      });
      expect(refused.status).toBe(400);
    },
  );

  test('Medium: a PATCH that changes nothing answers 400 (catches: a PATCH with nothing to change bumping the version)', async () => {
    const user = await h.newUser();
    const task = await newCard(user);
    expect((await h.api(user, 'PATCH', `${api}/tasks/${task.id}`, { version: 1 })).status).toBe(
      400,
    );
  });
});

describe('POST /tasks/:id/move', () => {
  test('Medium: a move answers the moved card at the next version (catches: a move not answering with the card)', async () => {
    const user = await h.newUser();
    const task = await newCard(user);
    const moved = await h.api(user, 'POST', `${api}/tasks/${task.id}/move`, {
      version: 1,
      to: 'done',
      reason: 'shipped',
    });
    expect(moved.status).toBe(200);
    expect(v.parse(TaskViewSchema, moved.json)).toMatchObject({ status: 'done', version: 2 });
  });

  test("Medium: a move tells the socket about every card it changed (catches: a move's side effect (a fired trigger) not reaching the owner's socket)", async () => {
    const user = await h.newUser();
    const waited = await newCard(user, 'waited on');
    const parkedCard = await newCard(user, 'parked');
    const parked = (
      await h.api(user, 'POST', `${api}/tasks/${parkedCard.id}/move`, { version: 1, to: 'parked' })
    ).json;
    await h.api(user, 'PATCH', `${api}/tasks/${parked.id}`, {
      version: parked.version,
      trigger: { kind: 'cardDone', taskId: waited.id },
    });
    const socket = h.connect(user);
    await socket.opened;
    await h.api(user, 'POST', `${api}/tasks/${waited.id}/move`, { version: 1, to: 'done' });
    const frames = [
      await socket.next((m) => m.kind === 'task' && m.row.id === waited.id),
      await socket.next((m) => m.kind === 'task' && m.row.id === parked.id),
    ];
    for (const frame of frames) v.parse(RowUpdatedMessageSchema, frame);
    expect(frames[1].row).toMatchObject({ status: 'backlog' });
    await socket.close();
  });

  test('Medium: a move into the status the card is in answers 409 with the card (catches: a refused move answering anything but 409 with the card)', async () => {
    const user = await h.newUser();
    const task = await newCard(user);
    await h.api(user, 'POST', `${api}/tasks/${task.id}/move`, { version: 1, to: 'done' });
    const again = await h.api(user, 'POST', `${api}/tasks/${task.id}/move`, {
      version: 2,
      to: 'done',
    });
    expect(again.status).toBe(409);
    expect(again.json.current).toMatchObject({ id: task.id, status: 'done' });
  });

  test('Medium: a move to blocked with no reason answers 400 (catches: a block with no reason accepted over HTTP)', async () => {
    const user = await h.newUser();
    const task = await newCard(user);
    const noReason = await h.api(user, 'POST', `${api}/tasks/${task.id}/move`, {
      version: 1,
      to: 'blocked',
    });
    expect(noReason.status).toBe(400);
  });
});

describe('todos', () => {
  const withTodos = async (): Promise<{
    user: number;
    task: TaskView;
    first: { id: number; position: number };
    second: { id: number; position: number };
  }> => {
    const user = await h.newUser();
    const task = await newCard(user);
    const todo = async (text: string) =>
      (await h.api(user, 'POST', `${api}/tasks/${task.id}/todos`, { text })).json;
    return { user, task, first: await todo('one'), second: await todo('two') };
  };

  test('Medium: todos are appended in order (catches: a todo appended out of order)', async () => {
    const { first, second } = await withTodos();
    expect([first.position, second.position]).toEqual([0, 1]);
    v.parse(TaskTodoViewSchema, first);
  });

  test('Medium: ticking a todo answers the row and tells the socket (catches: a tick not answering the row, or not published)', async () => {
    const { user, first } = await withTodos();
    const socket = h.connect(user);
    await socket.opened;
    const ticked = await h.api(user, 'PATCH', `${api}/todos/${first.id}`, { done: true });
    expect(ticked.json).toMatchObject({ id: first.id, done: true, text: 'one' });
    await socket.next((m) => m.kind === 'taskTodo' && m.row.done === true);
    await socket.close();
  });

  test('Medium: deleting a todo answers its id and card and tells the socket (catches: the delete not answering { id, taskId }, or not published)', async () => {
    const { user, task, second } = await withTodos();
    const socket = h.connect(user);
    await socket.opened;
    const removed = await h.api(user, 'DELETE', `${api}/todos/${second.id}`);
    expect(removed.json).toEqual({ id: second.id, taskId: task.id });
    await socket.next((m) => m.kind === 'taskTodoRemoved' && m.row.id === second.id);
    await socket.close();
  });

  test("Medium: adding, ticking and deleting todos leave the card version alone (catches: a todo write bumping its card's version (an agent ticking a step would make the owner's open edit stale))", async () => {
    const { user, first, second } = await withTodos();
    await h.api(user, 'PATCH', `${api}/todos/${first.id}`, { done: true });
    await h.api(user, 'DELETE', `${api}/todos/${second.id}`);
    const board = (await h.api(user, 'GET', `${api}/board`)).json;
    expect(board.tasks[0].version).toBe(1);
    expect(board.todos).toHaveLength(1);
  });
});

describe('plans', () => {
  const newPlan = async (user: number): Promise<v.InferOutput<typeof BoardPlanPageViewSchema>> =>
    v.parse(
      BoardPlanPageViewSchema,
      (
        await h.api(user, 'POST', `${api}/plans`, {
          title: 'Ship the board',
          projectId: await h.newProject(user, 'board'),
        })
      ).json,
    );
  const edit = (user: number, id: number) =>
    h.api(user, 'PATCH', `${api}/plans/${id}`, {
      version: 1,
      status: 'inProgress',
      body: '# Ship\n\n- the board',
    });

  test('High: a plan is created in its project in the backlog at version 1, and never without one (bug: a create answering something other than an empty backlog plan in its project; a plan made with no project, or an edit clearing its project (the orphan plans the nullable column let in), accepted or answered 500 instead of 400)', async () => {
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'board');
    const created = await h.api(user, 'POST', `${api}/plans`, { title: 'Ship', projectId });
    const plan = v.parse(BoardPlanPageViewSchema, created.json);
    expect(plan).toMatchObject({ status: 'backlog', version: 1, projectId, body: '' });
    const refused = await Promise.all([
      h.api(user, 'POST', `${api}/plans`, { title: 'Nowhere' }),
      h.api(user, 'POST', `${api}/plans`, { title: 'Nowhere', projectId: null }),
      h.api(user, 'PATCH', `${api}/plans/${plan.id}`, { version: 1, projectId: null }),
    ]);
    expect(refused.map((answer) => [answer.status, answer.json.issues?.[0]?.path])).toEqual([
      [400, 'projectId'],
      [400, 'projectId'],
      [400, 'projectId'],
    ]);
    const page = await h.api(user, 'GET', `${api}/plans/${plan.id}`);
    expect(page.json).toMatchObject({ projectId: plan.projectId, version: 1 });
  });

  test('Medium: a plan edit answers the plan at the next version (catches: a plan edit ignoring the version)', async () => {
    const user = await h.newUser();
    const edited = await edit(user, (await newPlan(user)).id);
    expect(edited.json).toMatchObject({
      status: 'inProgress',
      version: 2,
      body: '# Ship\n\n- the board',
    });
  });

  test('Medium: a plan edit reaches the socket without the body (catches: a plan write not published, or published with its whole body)', async () => {
    const user = await h.newUser();
    const plan = await newPlan(user);
    const socket = h.connect(user);
    await socket.opened;
    await edit(user, plan.id);
    const frame = await socket.next((m) => m.kind === 'boardPlan' && m.row.version === 2);
    expect(frame.row).not.toHaveProperty('body');
    await socket.close();
  });

  test("Medium: the page carries the body and the board list does not (catches: the board list carrying every plan's body)", async () => {
    const user = await h.newUser();
    const plan = await newPlan(user);
    await edit(user, plan.id);
    const page = await h.api(user, 'GET', `${api}/plans/${plan.id}`);
    expect(v.parse(BoardPlanPageViewSchema, page.json).body).toBe('# Ship\n\n- the board');
    const listed = await h.api(user, 'GET', `${api}/board`);
    expect(listed.json.plans[0]).not.toHaveProperty('body');
  });

  test('Medium: a stale plan edit answers 409 with the current plan (catches: a 409 without the current plan)', async () => {
    const user = await h.newUser();
    const plan = await newPlan(user);
    await edit(user, plan.id);
    const stale = await h.api(user, 'PATCH', `${api}/plans/${plan.id}`, { version: 1, title: 'x' });
    expect(stale.status).toBe(409);
    expect(stale.json.current).toMatchObject({ id: plan.id, version: 2 });
  });

  test("Medium: another user's plan page answers 404 (catches: another user reading a plan page)", async () => {
    expect((await h.api(seed.stranger, 'GET', `${api}/plans/${seed.ownerPlan}`)).status).toBe(404);
  });

  test('Medium: paragraphs render the body in OPORD order, and a body sent beside them answers 400 (catches: a plan with paragraphs keeping a stale or hand-written body, so a reader of `body` sees something other than the paragraphs; or a body sent beside them silently dropped)', async () => {
    const user = await h.newUser();
    const plan = await newPlan(user);
    const written = await h.api(user, 'PATCH', `${api}/plans/${plan.id}`, {
      version: 1,
      paragraphs: { intent: 'Ship it whole', situation: 'The board exists' },
    });
    expect(v.parse(BoardPlanPageViewSchema, written.json).body).toBe(
      '## Situation\n\nThe board exists\n\n## Intent\n\nShip it whole',
    );
    const handWritten = await h.api(user, 'PATCH', `${api}/plans/${plan.id}`, {
      version: 2,
      body: 'by hand',
    });
    expect([handWritten.status, handWritten.json.error]).toEqual([
      400,
      expect.stringContaining('rendered'),
    ]);
  });

  test("High: a quoted intent needs a message of the user own sessions, and loses it when no longer quoted (bug: a plan recorded as quoting the owner with no message to check the quote against; a quote pointed at a message in another user's session; an intent that stops being quoted keeping the old quote's message, so a reader takes an approved intent for the owner's words)", async () => {
    const { default: Session } = await import('../database/models/Session');
    const { default: SessionMessage } = await import('../database/models/SessionMessage');
    const messageOf = async (owner: number): Promise<number> => {
      const sessionId = crypto.randomUUID();
      await Session.create({ id: sessionId, accountId: await h.newAccount(owner), userId: owner });
      return (await SessionMessage.create({ sessionId, type: 'user', payload: {} })).id;
    };
    const user = await h.newUser();
    const plan = await newPlan(user);
    const quote = (intentMessageId?: number) =>
      h.api(user, 'PATCH', `${api}/plans/${plan.id}`, {
        version: 1,
        intentSource: 'quoted',
        ...(intentMessageId === undefined ? {} : { intentMessageId }),
      });
    expect((await quote()).status).toBe(400);
    const theirs = await quote(await messageOf(seed.stranger));
    expect([theirs.status, theirs.json.error]).toEqual([
      400,
      expect.stringContaining('does not exist'),
    ]);
    const mine = await messageOf(user);
    expect((await quote(mine)).json).toMatchObject({
      intentSource: 'quoted',
      intentMessageId: mine,
    });
    const approved = await h.api(user, 'PATCH', `${api}/plans/${plan.id}`, {
      version: 2,
      intentSource: 'approved',
    });
    expect(approved.json).toMatchObject({ intentSource: 'approved', intentMessageId: null });
  });

  test("High: two edits at once that would make a parent loop: one lands, the other answers 400 (bug: two edits at once, each fine alone (A's parent B, B's parent A), both passing a chain walk that cannot see the other's uncommitted link, leaving a parent chain that loops; or the two deadlocking on each other's row (each holds its own plan and its key check wants the other's), so one answers 500)", async () => {
    const user = await h.newUser();
    const [a, b] = [await newPlan(user), await newPlan(user)];
    const link = (id: number, parentPlanId: number) =>
      h.api(user, 'PATCH', `${api}/plans/${id}`, { version: 1, parentPlanId });
    const answers = await Promise.all([link(a.id, b.id), link(b.id, a.id)]);
    expect(answers.map((answer) => answer.status).toSorted()).toEqual([200, 400]);
  });

  test("Medium: parent and supersedes links round-trip, and a loop or a stranger plan answers 400 (catches: a parent or superseded plan not stored or not read back on the board list; a plan linked to another user's plan; a parent chain that loops back to the plan)", async () => {
    const user = await h.newUser();
    const [older, newer] = [await newPlan(user), await newPlan(user)];
    const linked = await h.api(user, 'PATCH', `${api}/plans/${newer.id}`, {
      version: 1,
      parentPlanId: older.id,
      supersedesPlanId: older.id,
    });
    expect(linked.json).toMatchObject({ parentPlanId: older.id, supersedesPlanId: older.id });
    const board = v.parse(BoardViewSchema, (await h.api(user, 'GET', `${api}/board`)).json);
    expect(board.plans.find((row) => row.id === newer.id)).toMatchObject({
      parentPlanId: older.id,
    });
    const loop = await h.api(user, 'PATCH', `${api}/plans/${older.id}`, {
      version: 1,
      parentPlanId: newer.id,
    });
    expect([loop.status, loop.json.error]).toEqual([400, expect.stringContaining('leads back')]);
    const theirs = await h.api(user, 'PATCH', `${api}/plans/${older.id}`, {
      version: 1,
      supersedesPlanId: seed.ownerPlan,
    });
    expect([theirs.status, theirs.json.error]).toEqual([
      400,
      expect.stringContaining('does not exist'),
    ]);
  });

  test("High: a PATCH that names a parent's line lists the plan under that line and a line that does not exist answers 400 with nothing written (bug: a plan whose parentPlanId and line key say one place while the strategic parent's record lists another, or a refused PATCH that still wrote the parent)", async () => {
    const user = await h.newUser();
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const child = await newPlan(user);
    const parent = await BoardPlan.create({
      userId: user,
      projectId: child.projectId,
      title: 'Goal',
      level: 'strategic',
      style: 'strategic',
      styleFields: {
        answers: {},
        target: { number: 1, unit: 'user', by: '2027-01-01' },
        spendCap: { amount: 0, currency: null, period: null, committed: 0 },
        lines: [{ key: 'L0', childType: 'rapid', after: [], owner: 1, childPlanIds: [] }],
        reviewBy: '2027-01-01',
        revision: 1,
        reopened: [],
        revisions: [],
      },
    });
    const patch = (version: number, body: object) =>
      h.api(user, 'PATCH', `${api}/plans/${child.id}`, { version, ...body });
    const missing = await patch(1, { parentPlanId: parent.id, lineKey: 'L9' });
    expect([missing.status, missing.json.error]).toEqual([
      400,
      expect.stringContaining('has no line L9; its lines are L0'),
    ]);
    expect((await BoardPlan.findByPk(parent.id))?.version).toBe(1);
    const attached = await patch(1, { parentPlanId: parent.id, lineKey: 'L0' });
    expect(attached.json).toMatchObject({ parentPlanId: parent.id, lineKey: 'L0', version: 2 });
    expect((await BoardPlan.findByPk(parent.id))?.toJSON()).toMatchObject({
      version: 2,
      styleFields: { lines: [{ key: 'L0', childPlanIds: [child.id] }] },
    });
    const detached = await patch(2, { parentPlanId: null });
    expect(detached.json).toMatchObject({ parentPlanId: null, lineKey: null });
    expect((await BoardPlan.findByPk(parent.id))?.styleFields).toMatchObject({
      lines: [{ key: 'L0', childPlanIds: [] }],
    });
  });
});

describe('PUT /board/grants', () => {
  const grantWorld = async (): Promise<{ user: number; mine: number; theirs: number }> => {
    const [user, stranger] = [await h.newUser(), await h.newUser()];
    return {
      user,
      mine: await makeAgent(user, 'Triage'),
      theirs: await makeAgent(stranger, 'Theirs'),
    };
  };

  test('Medium: a PUT replaces the list (catches: grants kept from an earlier PUT)', async () => {
    const { user, mine } = await grantWorld();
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
  });

  test("Medium: a grant naming another user's agent answers 400 (catches: a grant naming another user's agent accepted)", async () => {
    const { user, theirs } = await grantWorld();
    const put = await h.api(user, 'PUT', `${api}/board/grants`, [
      { agentId: theirs, status: 'backlog' },
    ]);
    expect(put.status).toBe(400);
  });

  test('Medium: the same grant listed twice answers 400 and leaves the list as it was (catches: the same grant listed twice failing with a database error instead of a 400)', async () => {
    const { user, mine } = await grantWorld();
    await h.api(user, 'PUT', `${api}/board/grants`, [{ agentId: mine, status: 'inReview' }]);
    const twice = await h.api(user, 'PUT', `${api}/board/grants`, [
      { agentId: mine, status: 'backlog' },
      { agentId: mine, status: 'backlog' },
    ]);
    expect(twice.status).toBe(400);
    expect((await h.api(user, 'GET', `${api}/board/grants`)).json).toEqual([
      { agentId: mine, status: 'inReview' },
    ]);
  });
});

describe('PUT /agents/:id boardGrants', () => {
  const boardTools = ['mcp__hub__move_task', 'mcp__hub__read_board', 'mcp__hub__read_task'];

  const bodyOf = (agent: Record<string, unknown>, boardGrants?: Array<string>): object => ({
    name: agent['name'],
    definition: agent['definition'],
    defaultModel: agent['defaultModel'],
    defaultEffort: agent['defaultEffort'],
    tools: agent['tools'],
    roleIds: [],
    ruleIds: [],
    runbookIds: [],
    projectIds: [],
    excludedRuleIds: [],
    excludedRunbookIds: [],
    ...(boardGrants === undefined ? {} : { boardGrants }),
  });

  test("Medium: boardGrants replace, keep when left out, clear with [], and grant the board tools (catches: a save that drops the grants it was not sent, clears or rewrites another agent's rows, stores them in a different order than the board's, leaves the agent's granted hub tools without the board tools its grants hold, or pushes no row when only the grants changed (another tab keeps the old Board tab))", async () => {
    const user = await h.newUser();
    const [mine, other] = [
      await h.newAgent(user, { name: 'Mine' }),
      await h.newAgent(user, { name: 'Other' }),
    ];
    await h.api(user, 'PUT', `${api}/board/grants`, [{ agentId: other, status: 'parked' }]);
    const socket = h.connect(user);
    await socket.opened;
    const path = `${api}/agents/${mine}`;
    const before = (await h.api(user, 'GET', path)).json;
    expect(before.boardGrants).toEqual([]);

    const set = await h.api(user, 'PUT', path, bodyOf(before, ['needsReview', 'backlog']));
    expect(set.status).toBe(200);
    expect(set.json.boardGrants).toEqual(['backlog', 'needsReview']);
    const pushed = await socket.next(
      (m) => m.type === 'rowUpdated' && m.kind === 'agent' && m.row.id === mine,
    );
    expect(pushed.row.boardGrants).toEqual(['backlog', 'needsReview']);
    const held = (await h.api(user, 'GET', path)).json;
    expect(held.grantedHubTools).toEqual(expect.arrayContaining(boardTools));

    const kept = await h.api(user, 'PUT', path, bodyOf(before));
    expect(kept.json.boardGrants).toEqual(['backlog', 'needsReview']);
    expect((await h.api(user, 'GET', `${api}/board/grants`)).json).toEqual([
      { agentId: mine, status: 'backlog' },
      { agentId: mine, status: 'needsReview' },
      { agentId: other, status: 'parked' },
    ]);

    const cleared = await h.api(user, 'PUT', path, bodyOf(before, []));
    expect(cleared.json.boardGrants).toEqual([]);
    const after = (await h.api(user, 'GET', path)).json;
    expect(after.grantedHubTools.filter((tool: string) => boardTools.includes(tool))).toEqual([]);
    expect((await h.api(user, 'GET', `${api}/board/grants`)).json).toEqual([
      { agentId: other, status: 'parked' },
    ]);
    await socket.close();
  });

  test('High: 500 on concurrent grant writes (PUT /board/grants twice, and against PUT /agents/:id) (bug: two grant writes for one agent landing together deleting and inserting in separate transactions, so the second ends in a unique violation answered 500 instead of last write wins)', async () => {
    const user = await h.newUser();
    const mine = await h.newAgent(user, { name: 'Raced' });
    const before = (await h.api(user, 'GET', `${api}/agents/${mine}`)).json;
    const boardWrites = Array.from({ length: 6 }, () =>
      h.api(user, 'PUT', `${api}/board/grants`, [
        { agentId: mine, status: 'backlog' },
        { agentId: mine, status: 'parked' },
      ]),
    );
    const agentWrites = Array.from({ length: 6 }, () =>
      h.api(user, 'PUT', `${api}/agents/${mine}`, bodyOf(before, ['parked', 'backlog'])),
    );
    const answers = await Promise.all([...boardWrites, ...agentWrites]);
    expect(answers.map((answer) => answer.status)).toEqual(answers.map(() => 200));
    expect((await h.api(user, 'GET', `${api}/board/grants`)).json).toEqual([
      { agentId: mine, status: 'backlog' },
      { agentId: mine, status: 'parked' },
    ]);
  });
});

describe('PUT /agents/:id boardAdmin', () => {
  const adminTools = ['mcp__hub__read_board', 'mcp__hub__read_task', 'mcp__hub__update_task'];

  const bodyOf = (agent: Record<string, unknown>, boardAdmin?: boolean): object => ({
    name: agent['name'],
    definition: agent['definition'],
    defaultModel: agent['defaultModel'],
    defaultEffort: agent['defaultEffort'],
    tools: agent['tools'],
    roleIds: [],
    ruleIds: [],
    runbookIds: [],
    projectIds: [],
    excludedRuleIds: [],
    excludedRunbookIds: [],
    ...(boardAdmin === undefined ? {} : { boardAdmin }),
  });

  test("High: the owner sets, keeps and clears it, which holds update_task and the reads, never move_task (bug: a new agent that starts as a board admin; a save that drops or flips the switch it was not sent; a switch that grants no tools (an admin with no tool list cannot call update_task) or grants move_task (admin is not a grant); another user's agent set by this owner; or no row pushed, so another tab keeps the old Board tab)", async () => {
    const user = await h.newUser();
    const mine = await h.newAgent(user, { name: 'Mine', tools: [] });
    const socket = h.connect(user);
    await socket.opened;
    const path = `${api}/agents/${mine}`;
    const before = (await h.api(user, 'GET', path)).json;
    expect(before.boardAdmin).toBe(false);
    expect(before.grantedHubTools).not.toContain('mcp__hub__update_task');

    const set = await h.api(user, 'PUT', path, bodyOf(before, true));
    expect(set.status).toBe(200);
    expect(set.json.boardAdmin).toBe(true);
    const pushed = await socket.next(
      (m) => m.type === 'rowUpdated' && m.kind === 'agent' && m.row.id === mine,
    );
    expect(pushed.row.boardAdmin).toBe(true);
    const held = (await h.api(user, 'GET', path)).json;
    expect(held.grantedHubTools).toEqual(expect.arrayContaining(adminTools));
    expect(held.grantedHubTools).not.toContain('mcp__hub__move_task');

    const kept = await h.api(user, 'PUT', path, bodyOf(before));
    expect(kept.json.boardAdmin).toBe(true);

    const cleared = await h.api(user, 'PUT', path, bodyOf(before, false));
    expect(cleared.json.boardAdmin).toBe(false);
    const after = (await h.api(user, 'GET', path)).json;
    expect(after.grantedHubTools.filter((tool: string) => adminTools.includes(tool))).toEqual([]);

    const created = await h.api(user, 'POST', `${api}/agents`, {
      ...bodyOf(before),
      name: 'Fresh',
      boardAdmin: true,
    });
    expect(created.status).toBe(201);
    expect(created.json.boardAdmin).toBe(false);

    const stranger = await h.newUser();
    expect((await h.api(stranger, 'PUT', path, bodyOf(before, true))).status).toBe(404);
    await socket.close();
  });
});

describe('Medium: another user\'s cards (catches: one user reading or changing another\'s card, todo or plan (IDOR), or an answer that distinguishes "not yours" from "missing")', () => {
  test('a card, todo and plan route answers 404 to a stranger', async () => {
    const { stranger, ownerTask, ownerTodo, ownerPlan } = seed;
    const attempts = await Promise.all([
      h.api(stranger, 'GET', `${api}/tasks/${ownerTask}/history`),
      h.api(stranger, 'PATCH', `${api}/tasks/${ownerTask}`, { version: 1, title: 'x' }),
      h.api(stranger, 'POST', `${api}/tasks/${ownerTask}/move`, { version: 1, to: 'queued' }),
      h.api(stranger, 'POST', `${api}/tasks/${ownerTask}/todos`, { text: 'x' }),
      h.api(stranger, 'PATCH', `${api}/todos/${ownerTodo}`, { done: true }),
      h.api(stranger, 'DELETE', `${api}/todos/${ownerTodo}`),
      h.api(stranger, 'PATCH', `${api}/plans/${ownerPlan}`, { version: 1, title: 'x' }),
    ]);
    expect(attempts.map((response) => response.status)).toEqual([
      404, 404, 404, 404, 404, 404, 404,
    ]);
  });

  test("a stranger's board holds none of the owner's rows", async () => {
    const theirBoard = (await h.api(seed.stranger, 'GET', `${api}/board`)).json;
    expect(theirBoard).toEqual({ plans: [], tasks: [], todos: [] });
  });

  test("a card naming another user's card in dependsOn answers 400", async () => {
    const named = await h.api(seed.stranger, 'POST', `${api}/tasks`, {
      title: 'x',
      dependsOn: [seed.ownerTask],
    });
    expect(named.status).toBe(400);
  });
});
