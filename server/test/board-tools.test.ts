import { withDispatchCard } from './dispatchCard';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';
import { textOf as messageText } from '../modules/claude/turnInput';

/*
 * The board's hub tools as an agent calls them: the real app, database, dispatch and hub tool path,
 * with the agent runner replaced by a stub (harness.ts, as in hub-tools.test.ts), each tool called
 * through the handler its run was given, bound to the session that run belongs to. Medium tier: two
 * flows of a lead and its worker through the seven card and plan tools, with the refusals a caller
 * handles differently along the way. The rules the tools call are tested once, in
 * board-agent.test.ts. The lesson tools and the owner's /lessons routes get one flow (Medium) and
 * their authorization negatives (High) here, since no other file runs lessons. Run with the compose
 * stack up: see harness.ts.
 */

const runs: Array<{ sessionId: string; prompt: string; options: RunOptions }> = [];

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  runs.push({
    sessionId: session.id,
    prompt: typeof prompt === 'string' ? prompt : messageText(prompt.at(-1) ?? ''),
    options,
  });
  const tokens = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
  const done = (async () => {
    await Bun.sleep(5);
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: 'ok' }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens,
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  return { send: () => null, cancel: () => undefined, done };
};

let h: Harness;

const BOARD_TOOLS = [
  'mcp__hub__read_board',
  'mcp__hub__read_task',
  'mcp__hub__accept_task',
  'mcp__hub__move_task',
  'mcp__hub__report_understanding',
  'mcp__hub__update_task',
  'mcp__hub__create_task',
  'mcp__hub__record_lesson',
  'mcp__hub__review_lesson',
  'mcp__hub__mark_lesson_applied',
];

// A plan row the way the owner makes one: agents write plans through plan_start only.
const newPlanRow = async (user: number, title: string, projectId: number): Promise<number> => {
  const created = await h.api(user, 'POST', '/api/v1/plans', { title, projectId });
  expect(created.status).toBe(200);
  return Number((created.json as { id: number }).id);
};

type Call = (tool: string, input: Record<string, unknown>) => Promise<ToolText>;

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

const toolsOf =
  (options: RunOptions): Call =>
  async (tool, input) => {
    const definition = (options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    return (await definition.handler(await withDispatchCard(tool, input), {
      signal: new AbortController().signal,
    })) as ToolText;
  };

const untilRun = async (
  find: (run: (typeof runs)[number]) => boolean,
): Promise<(typeof runs)[number]> => {
  for (let waited = 0; waited < 5000; waited += 5) {
    const found = runs.find(find);
    if (found !== undefined) return found;
    await Bun.sleep(5);
  }
  throw new Error('the run did not start');
};

interface World {
  user: number;
  workerId: number;
  leadId: number;
  project: number;
  lead: Call;
  worker: Call;
}

let w: World;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
  });
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  const agent = async (name: string, extra: Array<string> = []): Promise<number> =>
    h.newAgent(user, { name, tools: ['Read', ...BOARD_TOOLS, ...extra], projectIds: [project] });
  // only the lead has read_plan attached: the worker holds every board tool and the board tab's
  // reads, and still has no read_plan
  const [leadId, workerId] = await Promise.all([
    agent('Lead', ['mcp__hub__read_plan']),
    agent('Worker'),
  ]);
  await h.newLine(user, await h.newSeat(user, leadId), await h.newSeat(user, workerId));
  const start = async (agentId: number, text: string): Promise<Call> => {
    const socket = h.connect(user);
    await socket.opened;
    socket.send({ type: 'send', agentId, projectId: project, text });
    for (let waited = 0; waited < 5000; waited += 5) {
      const run = runs.find((candidate) => candidate.prompt === text);
      if (run !== undefined) {
        await socket.close();
        return toolsOf(run.options);
      }
      await Bun.sleep(5);
    }
    throw new Error('the run did not start');
  };
  const [lead, worker] = await Promise.all([
    start(leadId, 'lead run'),
    start(workerId, 'worker run'),
  ]);
  w = { user, workerId, leadId, project, lead, worker };
  planId = await newPlanRow(user, 'Pool', project);
});

afterAll(async () => {
  await h.stop();
});

// A queued card, planned and queued by the lead, made by the test that needs it so that it starts
// at the call it proves. The plan is the lead's, made once in beforeAll.
let planId = 0;

// A step the worker adds through update_task and ticks at once, so finishing the card is not held
// by an unticked step.
const addTickedStep = async (id: number, text: string): Promise<void> => {
  const added = textOf(await w.worker('update_task', { id, addSteps: [text] }));
  const stepId = Number(/stepId (\d+), open/.exec(added)?.[1]);
  await w.worker('update_task', { id, tickSteps: [{ stepId, done: true }] });
};

const takeCard = async (): Promise<number> => {
  const { workerId, project, lead } = w;
  const made = textOf(
    await lead('create_task', {
      title: 'Build it',
      verifyLenses: ['none'],
      verifyNoneReason: 'a fixture card',
      planId,
      projectId: project,
      assignedAgentId: workerId,
      exitTest: 'it runs',
    }),
  );
  const id = Number(/#(\d+)/.exec(made)?.[1]);
  await lead('move_task', { id, to: 'queued' });
  return id;
};

describe('the board tools', () => {
  // Bug caught: a card the lead planned and queued missing from the worker's board, or listed
  // without what it waits on.
  test('a queued card is on the worker board as ready to start', async () => {
    const id = await takeCard();
    const listed = textOf(await w.worker('read_board', {}));
    expect(listed).toContain(`#${id} queued "Build it"`);
    expect(listed).toContain('queued: ready to start');
    expect(listed).not.toContain('parked:');
  });

  // Bug caught: accept wired to the wrong identity, a lead accepting its worker's card, or a refusal
  // that does not say why.
  test('the lead cannot accept its worker card, and is told only the agent card can', async () => {
    const refused = await w.lead('accept_task', { id: await takeCard() });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('Only the agent card');
  });

  // Bug caught: a second accept by the holder starting the card again instead of saying it is held.
  test('the worker accepts its card, and a second accept says it is already accepted', async () => {
    const id = await takeCard();
    const accepted = textOf(await w.worker('accept_task', { id }));
    expect(accepted).toContain('now inProgress');
    expect(accepted).toContain('update_task addSteps');
    const again = textOf(await w.worker('accept_task', { id }));
    expect(again).toContain('already accepted');
  });

  // Bug caught: an agent write that never reaches the owner's open board.
  test('an accept reaches the owner board socket with the holding session', async () => {
    const id = await takeCard();
    const board = h.connect(w.user);
    await board.opened;
    await w.worker('accept_task', { id });
    const frame = await board.next(
      (message) =>
        message.type === 'rowUpdated' &&
        message.kind === 'task' &&
        message.row.id === id &&
        message.row.status === 'inProgress',
    );
    expect(frame.row.acceptedSessionId).not.toBeNull();
    await board.close();
  });

  // Bug caught: finishing a card as the wrong actor, or the board and the history not showing it;
  // a card with an exit test finished with no claims (or an empty list), or claims that are not kept
  // on the card for the board and a later verifier to read.
  test('the worker finishes its card with claims: refused without them, kept with them', async () => {
    const id = await takeCard();
    await w.worker('accept_task', { id });
    await addTickedStep(id, 'do it');
    for (const attempt of [{}, { claims: [] }]) {
      const refused = await w.worker('move_task', { id, to: 'done', ...attempt });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain('needs claims');
    }
    expect(textOf(await w.worker('read_task', { id }))).toContain('Status: inProgress');
    const claims = [
      { criterion: 'it runs', evidence: 'bun run test: 12 pass, log at out/test.log' },
    ];
    expect(textOf(await w.worker('move_task', { id, to: 'done', claims }))).toContain('now done');
    const { default: Task } = await import('../database/models/Task');
    expect((await Task.findByPk(id))?.claims).toEqual(claims);
    expect(textOf(await w.lead('read_task', { id }))).toContain(
      'Claims:\n- it runs: bun run test: 12 pass, log at out/test.log',
    );
    expect(textOf(await w.worker('read_board', {}))).toContain(
      'done or cancelled cards not listed',
    );
    expect(textOf(await w.worker('read_task', { id }))).toContain('inProgress to done by Worker');
  });

  // Medium tier. Bug caught: the tool's own input schema still cutting evidence at the old 2,000
  // characters while the shared claim limit is 4,000, so a long finding is refused before the board.
  test('move_task takes claim evidence of 4,000 characters and refuses 4,001', async () => {
    const id = await takeCard();
    await w.worker('accept_task', { id });
    await addTickedStep(id, 'do it');
    const claimWith = (evidence: string) => [{ criterion: 'it runs', evidence }];
    const tooLong = await w.worker('move_task', {
      id,
      to: 'done',
      claims: claimWith('x'.repeat(4001)),
    });
    expect(tooLong.isError).toBe(true);
    const claims = claimWith('x'.repeat(4000));
    expect(textOf(await w.worker('move_task', { id, to: 'done', claims }))).toContain('now done');
    const { default: Task } = await import('../database/models/Task');
    expect((await Task.findByPk(id))?.claims).toEqual(claims);
  });

  // Medium tier. Bug caught: move_task's input schema dropping skippedSteps, so the gate's way past
  // an open step does not reach the board, or the refusal not naming the open step to the agent.
  test('move_task refuses an unticked step by name, and skippedSteps finishes it with the reason kept', async () => {
    const id = await takeCard();
    await w.worker('accept_task', { id });
    const added = textOf(await w.worker('update_task', { id, addSteps: ['2026-12-06 decisions'] }));
    const stepId = Number(/stepId (\d+), open/.exec(added)?.[1]);
    const refused = await w.worker('move_task', { id, to: 'needsReview' });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain(`stepId ${stepId}: 2026-12-06 decisions`);
    const skippedSteps = [{ stepId, reason: 'a decision, kept in the notes' }];
    const claims = [{ criterion: 'it runs', evidence: 'bun run test: green' }];
    const finished = await w.worker('move_task', { id, to: 'needsReview', skippedSteps, claims });
    expect(textOf(finished)).toContain('now needsReview');
    expect(textOf(await w.lead('read_task', { id }))).toContain('a decision, kept in the notes');
  });

  // Medium tier. Bug caught: move_task's blockedBy "owner" stored under the wrong name or not at
  // all (the card then waits on the lead, not the owner), or the tools still printing the stored
  // name "patrick" for a card that waits on the owner.
  test('blockedBy "owner" blocks the card on the owner, and every tool says owner', async () => {
    const id = await takeCard();
    await w.worker('accept_task', { id });
    const blocked = await w.worker('move_task', {
      id,
      to: 'blocked',
      reason: 'Order the quiet case fan, $34',
      blockedBy: 'owner',
    });
    expect(textOf(blocked)).toContain('now blocked');
    const { default: Task } = await import('../database/models/Task');
    expect((await Task.findByPk(id))?.blockedBy).toBe('patrick');
    const read = textOf(await w.lead('read_task', { id }));
    expect(read).toContain('blocked on owner: Order the quiet case fan, $34');
    expect(textOf(await w.lead('read_board', {}))).toContain('blocked on owner');
    const refused = await w.lead('move_task', { id, to: 'queued' });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('waits on the owner');
    for (const text of [read, textOf(refused)]) expect(text.toLowerCase()).not.toContain('patrick');
  });

  // Bug caught: a notes edit that overwrites a newer one without sending the current text back.
  test('a worker edit against a stale version is refused with the owner current notes', async () => {
    const { user, worker } = w;
    const id = await takeCard();
    await worker('accept_task', { id });
    const version = Number(/Version: (\d+)/.exec(textOf(await worker('read_task', { id })))?.[1]);
    const ownerEdit = await h.api(user, 'PATCH', `/api/v1/tasks/${id}`, {
      version,
      notes: 'owner was here',
    });
    expect(ownerEdit.status).toBe(200);
    const stale = await worker('update_task', { id, version, notes: 'worker notes' });
    expect(stale.isError).toBe(true);
    expect(textOf(stale)).toContain('owner was here');
    expect(textOf(stale)).toContain(`version ${ownerEdit.json.version}`);
  });

  // Bug caught: update_task's input dropping a date trigger (the tool's schema not carrying it),
  // or the seen-card rule of cardDone refusing a trigger that names no card.
  test('a lead parks its worker card on a date with update_task, and read_task shows it', async () => {
    const id = await takeCard();
    expect(textOf(await w.lead('move_task', { id, to: 'parked' }))).toContain('now parked');
    const at = '2099-01-01T00:00:00.000Z';
    const saved = await w.lead('update_task', { id, trigger: { kind: 'date', at } });
    expect(saved.isError).toBeUndefined();
    expect(textOf(await w.lead('read_task', { id }))).toContain(`Trigger: the time ${at} comes`);
  });

  // Bug caught: a block with no reason accepted.
  test('a block with no reason is refused and says a reason is needed', async () => {
    const id = await takeCard();
    await w.worker('accept_task', { id });
    expect(textOf(await w.worker('move_task', { id, to: 'blocked' }))).toContain('needs a reason');
  });
});

describe('read_plan', () => {
  const readPlan = async (id: number): Promise<string> => textOf(await w.lead('read_plan', { id }));

  // Bug caught: read_plan on by default (granted by the board settings or to every agent), or
  // reaching a plan outside the caller's projects or another user's, or telling
  // those apart from a missing plan; or the Plan page's body and fields not reaching the agent.
  test('an attached agent reads a plan in its project whole; every other plan is Plan not found', async () => {
    const { user, project } = w;
    const planned = await h.api(user, 'POST', '/api/v1/plans', {
      title: 'Ship the pool',
      projectId: project,
      paragraphs: { mission: 'Build the pool.' },
      measures: [{ kind: 'effectiveness', text: 'Pool opens' }],
    });
    expect(planned.status).toBe(200);
    const id = (planned.json as { id: number }).id;
    const read = await readPlan(id);
    expect(read).toContain(`Plan ${id} "Ship the pool"`);
    expect(read).toContain(`Project: ${project}`);
    expect(read).toContain('- effectiveness: Pool opens');
    expect(read).toContain('## Mission\n\nBuild the pool.');

    const elsewhere = await newPlanRow(user, 'Beta plan', await h.newProject(user, 'beta'));
    const stranger = await h.newUser();
    const foreign = await newPlanRow(stranger, 'Theirs', await h.newProject(stranger, 'theirs'));
    const refusals = await Promise.all(
      [elsewhere, foreign, foreign + 10_000].map(async (other) =>
        w.lead('read_plan', { id: other }),
      ),
    );
    expect(refusals.map((refusal) => refusal.isError)).toEqual([true, true, true]);
    expect(refusals.map(textOf)).toEqual(Array(3).fill('Read refused: Plan not found'));

    await expect(w.worker('read_plan', { id })).rejects.toThrow('the run has no read_plan');
  });
});

describe('executing a card', () => {
  const filed = async (
    fields: Partial<import('../database/models/Task').TaskAttributes>,
  ): Promise<number> => {
    const { default: Task } = await import('../database/models/Task');
    const task = await Task.create({
      userId: w.user,
      title: 'Fan',
      status: 'queued',
      assignedAgentId: w.workerId,
      ...fields,
    });
    return task.id;
  };

  // A project on the hub's layout, its default branch holding src/old.ts and docs/spec.md.
  const repo = async (): Promise<{
    id: number;
    base: string;
    land: (files: Record<string, string>) => Promise<void>;
  }> => {
    const { saveProject } = await import('../modules/projects/projects');
    const { repoPath } = await import('../modules/worktrees/paths');
    const { projectTip } = await import('../modules/board/execution');
    const project = await saveProject(w.user, { name: 'Repo' });
    const land = async (files: Record<string, string>): Promise<void> =>
      commitToBranch(repoPath(project.id), 'main', files);
    await land({ 'src/old.ts': 'old', 'docs/spec.md': 'spec' });
    const base = await projectTip(w.user, project.id);
    if (base === null) throw new Error('the project has no tip');
    return { id: project.id, base, land };
  };

  // Bug caught: a worker handed a card without its plan's intent or its parent's, or one told to
  // re-read a citation that did not change (or not told about one that did), so it re-reads
  // everything or trusts a stale file.
  test('accept hands the worker the card, the intents, and only the citations that changed', async () => {
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const parent = await BoardPlan.create({
      userId: w.user,
      projectId: w.project,
      title: 'Quiet home',
      paragraphs: { intent: 'A PC nobody hears' },
    });
    const plan = await BoardPlan.create({
      userId: w.user,
      projectId: w.project,
      title: 'Fans',
      parentPlanId: parent.id,
      paragraphs: { intent: 'Swap the case fans\nfor the quiet ones' },
    });
    const { id: projectId, base, land } = await repo();
    const id = await filed({
      projectId,
      planId: plan.id,
      baseCommit: base,
      notes: 'Swap fan 3',
      exitTest: 'the case is quiet',
      links: ['src/old.ts:12-30', 'docs/spec.md', 'https://example.com/fans'],
    });
    await land({ 'src/old.ts': 'changed', 'README.md': 'unrelated' });
    const text = textOf(await w.worker('accept_task', { id }));
    expect(text).toContain('now inProgress');
    expect(text).toContain('Swap fan 3');
    expect(text).toContain('Done criteria (exit test):\nthe case is quiet');
    expect(text).toContain('> Swap the case fans\n> for the quiet ones');
    expect(text).toContain('> A PC nobody hears');
    expect(text).toContain('These citations are trusted');
    const reread = text.split('\n').find((line) => line.startsWith('Re-read these cited paths'));
    expect(reread).toContain('src/old.ts');
    expect(reread).not.toContain('docs/spec.md');
    expect(reread).not.toContain('example.com');
  });

  // Bug caught: an accept refused or crashed because git could not compare (the stamp is a commit the
  // repository does not hold), or a spike accepted without the time box and fallback it must apply.
  test('a spike states its box, and a citation check that cannot run never refuses the accept', async () => {
    const { predictedLine, timeBoxLine } = await import('../modules/board/spike');
    const { id: projectId } = await repo();
    const id = await filed({
      projectId,
      baseCommit: 'f'.repeat(40),
      links: ['src/old.ts'],
      exitTest: 'Is the cache safe?',
      notes: [
        '**Exit questions**:\n- Is the cache safe?',
        predictedLine('It is safe'),
        timeBoxLine(15, 'ship without the cache'),
      ].join('\n'),
    });
    const text = textOf(await w.worker('accept_task', { id }));
    expect(text).toContain('now inProgress');
    expect(text).toContain('Citation freshness not checked');
    expect(text).toContain('Time box: 15 minutes');
    expect(text).toContain('apply the fallback: ship without the cache');
    expect(text).toContain('Predicted answer, written before it started: It is safe');
    const claims = [
      { criterion: 'Is the cache safe?', evidence: 'No: test/cache.test.ts:40 races' },
    ];
    await addTickedStep(id, 'probe');
    await w.worker('move_task', { id, to: 'needsReview', claims });
    const read = textOf(await w.lead('read_task', { id }));
    expect(read).toContain('Predicted (before the spike started): It is safe');
    expect(read).toContain('Findings:\n- Is the cache safe?: No: test/cache.test.ts:40 races');
  });

  // Bug caught: report_understanding refused for a worker with nothing unclear, or messaging the
  // dispatcher when nothing was unclear, or never reaching it when something was; the line missing
  // from the card's history where the leader reads it; the call changing the card's status.
  test('a restatement is logged on the card, and only unclear points message the dispatcher', async () => {
    const { default: TaskEvent } = await import('../database/models/TaskEvent');
    const out = textOf(
      await w.lead('dispatch_agent', { agentId: w.workerId, projectId: w.project, text: 'fans' }),
    );
    const workerSession = /^sessionId: (\S+)$/m.exec(out)?.[1] ?? '';
    const run = await untilRun((candidate) => candidate.sessionId === workerSession);
    const worker = toolsOf(run.options);
    const leadSession = runs.find((candidate) => candidate.prompt === 'lead run')?.sessionId;
    const id = await filed({ title: 'Fan', exitTest: 'quiet' });
    await worker('accept_task', { id });

    const clear = textOf(
      await worker('report_understanding', { id, restatement: 'Swap fan 3', unclear: [] }),
    );
    expect(clear).toContain('Nothing was unclear');
    const asked = textOf(
      await worker('report_understanding', {
        id,
        restatement: 'Swap fan 3 and fan 4',
        unclear: ['Which fan model?', 'Is the warranty seal allowed to break?'],
      }),
    );
    expect(asked).toContain('The session that dispatched you has the list');
    const message = await untilRun(
      (candidate) =>
        candidate.sessionId === leadSession && candidate.prompt.includes('Which fan model?'),
    );
    expect(message.prompt).toContain('2. Is the warranty seal allowed to break?');
    expect(message.prompt).toContain(`send to sessionId ${workerSession}`);
    expect(
      runs.some(
        (candidate) =>
          candidate.prompt.includes('restated the card') &&
          !candidate.prompt.includes('Which fan model?'),
      ),
    ).toBe(false);

    const notes = (await TaskEvent.findAll({ where: { taskId: id }, order: [['id', 'ASC']] })).map(
      (event) => event.note,
    );
    expect(notes.slice(-2)).toEqual([
      'Understood: Swap fan 3\nUnclear: nothing',
      'Understood: Swap fan 3 and fan 4\nUnclear: 1. Which fan model? 2. Is the warranty seal allowed to break?',
    ]);
    expect(textOf(await worker('read_task', { id }))).toContain('Status: inProgress');
  });
});

describe('lessons', () => {
  const lesson = (fromPlanId: number, n: number): Record<string, unknown> => ({
    class: `Parallel agents with no shared schema diverge (${n})`,
    cause: 'The split came before the schema step',
    appliesWhen: 'Two or more agents write one contract',
    changeTargetKind: 'planQuestion',
    changeTarget: 'Operational: ask for the shared schema before the split',
    endState: 'The question is in the rapid sequence',
    fromPlanId,
  });
  const newPlan = async (title: string): Promise<number> => newPlanRow(w.user, title, w.project);
  const idOf = (text: string): number => Number(/Lesson (\d+)/.exec(text)?.[1]);
  const lessonUrl = (id: number): string => `/api/v1/lessons/${id}`;

  // Medium tier. Bug caught: a fourth lesson on one plan stored as pending (the three-lesson
  // default not held); an archive with no reason let through; an archived lesson gone from the
  // owner's reads or read without its reason; an owner edit against a stale version overwriting
  // the lead's review; an agent's lesson write never reaching the owner's open clients; the
  // owner's apply overwriting the lead who approved it, and an apply or a restore with no reason
  // wiping the reason a review gave; an applied lesson with no applied plan link.
  test('four lessons on one plan park the fourth, a lead reviews them, the owner applies one', async () => {
    const { user, worker, lead, leadId } = w;
    const plan = await newPlan('Reviewed');
    const socket = h.connect(user);
    await socket.opened;
    const recorded: Array<string> = [];
    for (const n of [1, 2, 3, 4])
      recorded.push(textOf(await worker('record_lesson', lesson(plan, n))));
    expect(recorded.map((text) => text.includes('recorded as pending'))).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(recorded[3]).toContain(`recorded as parked: plan ${plan} already had 3 lessons`);
    const [kept, archived] = recorded.map(idOf);
    await socket.next(
      (m) => m.kind === 'lesson' && m.row.id === kept && m.row.status === 'pending',
    );
    await socket.close();
    expect(textOf(await lead('review_lesson', {}))).toContain(
      `Lesson ${idOf(recorded[3] ?? '')} (parked`,
    );

    const bare = await lead('review_lesson', { lessonId: archived, status: 'archived' });
    expect(textOf(bare)).toContain('needs a reason');
    await lead('review_lesson', { lessonId: archived, status: 'archived', reason: 'An instance' });
    expect(
      textOf(
        await lead('review_lesson', {
          lessonId: kept,
          status: 'approved',
          reason: 'Fits the next plan',
        }),
      ),
    ).toContain(`Lesson ${kept} is now approved`);
    const read = await h.api(user, 'GET', lessonUrl(archived ?? 0));
    expect(read.json).toMatchObject({
      status: 'archived',
      statusReason: 'An instance',
      fromPlanId: plan,
    });
    const listed = await h.api(user, 'GET', `/api/v1/lessons?plan=${plan}&status=archived`);
    expect(listed.json.map((row: { id: number }) => row.id)).toEqual([archived]);

    const approved = await h.api(user, 'GET', lessonUrl(kept ?? 0));
    expect(approved.json).toMatchObject({ reviewedByKind: 'agent', version: 2 });
    const stale = await h.api(user, 'PATCH', lessonUrl(kept ?? 0), {
      version: 1,
      status: 'applied',
    });
    expect(stale.status).toBe(409);
    expect(stale.json.current).toMatchObject({ id: kept, status: 'approved', version: 2 });
    const appliedPlan = await newPlan('Applied in');
    const misplaced = await h.api(user, 'PATCH', lessonUrl(kept ?? 0), {
      version: 2,
      status: 'archived',
      reason: 'No',
      planId: appliedPlan,
    });
    expect(misplaced.status).toBe(400);
    const applied = await h.api(user, 'PATCH', lessonUrl(kept ?? 0), {
      version: 2,
      status: 'applied',
      planId: appliedPlan,
    });
    expect(applied.json).toMatchObject({
      status: 'applied',
      reviewedByKind: 'agent',
      reviewedByAgentId: leadId,
      statusReason: 'Fits the next plan',
      appliedPlanIds: [appliedPlan],
      version: 3,
    });

    const restored = await h.api(user, 'PATCH', lessonUrl(archived ?? 0), {
      version: read.json.version,
      status: 'approved',
    });
    expect(restored.json).toMatchObject({ status: 'approved', statusReason: 'An instance' });
    const parkedId = idOf(recorded[3] ?? '');
    const unparked = await h.api(user, 'PATCH', lessonUrl(parkedId), {
      version: 1,
      status: 'approved',
    });
    expect(unparked.json).toMatchObject({ status: 'approved', statusReason: null });
  });

  // High tier (authorization). Bug caught: an agent reviewing a lesson whose writer it does not
  // lead (here the worker reviewing its own lead's), so a writer's report can bury the lesson; or
  // another user reading or moving the owner's lesson through /lessons/:id.
  test('a lesson is refused to an agent that does not lead its writer, and to another user', async () => {
    const plan = await newPlan('Led');
    const id = idOf(textOf(await w.lead('record_lesson', lesson(plan, 1))));
    const refused = await w.worker('review_lesson', { lessonId: id, status: 'approved' });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('written by an agent you lead');
    const stranger = await h.newUser();
    expect((await h.api(stranger, 'GET', lessonUrl(id))).status).toBe(404);
    const moved = await h.api(stranger, 'PATCH', lessonUrl(id), { version: 1, status: 'approved' });
    expect(moved.status).toBe(404);
    expect((await h.api(w.user, 'GET', lessonUrl(id))).json).toMatchObject({
      status: 'pending',
      version: 1,
    });
  });

  // The owner sends a fresh lesson (written by the lead's worker) to a new session of the worker
  // and answers that session's tools; the sent text names mark_lesson_applied and the lesson.
  const sentLesson = async (
    plan: number,
    n: number,
  ): Promise<{ id: number; sessionId: string; call: Call }> => {
    const id = idOf(textOf(await w.worker('record_lesson', lesson(plan, n))));
    const message = `Apply it ${crypto.randomUUID()}`;
    const sent = await h.api(w.user, 'POST', `${lessonUrl(id)}/send`, {
      version: 1,
      target: { agentId: w.workerId, projectId: w.project },
      message,
    });
    expect(sent.status).toBe(200);
    const run = await untilRun((one) => one.prompt.startsWith(message));
    expect(run.prompt).toContain(`call mark_lesson_applied with lessonId ${id}`);
    return { id, sessionId: run.sessionId, call: toolsOf(run.options) };
  };

  // Medium tier. Bug caught: the agent a lesson was sent to cannot close it (the owner flips it by
  // hand); the approver overwritten by the agent that applied it; the owner's open clients not told;
  // a repeat call erroring or bumping the version; a hand_off successor of the session locked out.
  test('the agent a lesson was sent to marks it applied, keeping the approver, and so may its successor', async () => {
    const { user, workerId } = w;
    const plan = await newPlan('Applied');
    const socket = h.connect(user);
    await socket.opened;
    const sent = await sentLesson(plan, 1);
    const marked = await sent.call('mark_lesson_applied', { lessonId: sent.id, planId: plan });
    expect(textOf(marked)).toContain(`Lesson ${sent.id} is now applied`);
    await socket.next(
      (m) => m.kind === 'lesson' && m.row.id === sent.id && m.row.status === 'applied',
    );
    await socket.close();
    const listed = await h.api(user, 'GET', `/api/v1/lessons?plan=${plan}&status=applied`);
    expect(listed.json).toMatchObject([
      {
        id: sent.id,
        status: 'applied',
        reviewedByKind: 'owner',
        reviewedByAgentId: null,
        appliedByAgentId: workerId,
        appliedPlanIds: [plan],
        version: 4,
      },
    ]);

    expect(
      textOf(await sent.call('mark_lesson_applied', { lessonId: sent.id, planId: plan })),
    ).toContain('applied already');
    expect((await h.api(user, 'GET', lessonUrl(sent.id))).json.version).toBe(4);

    const taken = await sentLesson(plan, 2);
    const successor = await sentLesson(plan, 3);
    const { default: Session } = await import('../database/models/Session');
    await Session.update(
      { replacedBySessionId: successor.sessionId },
      { where: { id: taken.sessionId } },
    );
    expect(
      textOf(await successor.call('mark_lesson_applied', { lessonId: taken.id, planId: plan })),
    ).toContain('is now applied');
  });

  // High tier (authorization). Bug caught: an agent that was not given the lesson closing it (a
  // lead, another session of the worker, a session of the worker that was sent a different lesson);
  // a lesson never sent closed by an agent; a lesson that is not approved moved to applied; a
  // missing lesson answered as one that exists.
  test('every other caller of mark_lesson_applied is refused, and only approved lessons move', async () => {
    const plan = await newPlan('Refused');
    const mine = await sentLesson(plan, 1);
    const other = await sentLesson(plan, 2);
    const refuse = async (call: Call, lessonId: number, reason: string): Promise<void> => {
      const refused = await call('mark_lesson_applied', { lessonId, planId: plan });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain(reason);
    };
    await refuse(w.lead, mine.id, 'sent to your session');
    await refuse(other.call, mine.id, 'sent to your session');
    await refuse(mine.call, 999_999, 'Lesson not found');
    const unknownPlan = await mine.call('mark_lesson_applied', {
      lessonId: mine.id,
      planId: 999_999,
    });
    expect(textOf(unknownPlan)).toContain('Plan 999999 not found');

    const unsentId = idOf(textOf(await w.worker('record_lesson', lesson(plan, 3))));
    await w.lead('review_lesson', { lessonId: unsentId, status: 'approved' });
    await refuse(mine.call, unsentId, 'never sent');

    const archived = await h.api(w.user, 'GET', lessonUrl(other.id));
    await h.api(w.user, 'PATCH', lessonUrl(other.id), {
      version: archived.json.version,
      status: 'archived',
      reason: 'Withdrawn',
    });
    await refuse(other.call, other.id, 'is archived');

    const kept = await h.api(w.user, 'GET', lessonUrl(mine.id));
    expect(kept.json).toMatchObject({ status: 'approved', appliedByAgentId: null });
  });

  // Medium tier (the send route through HTTP), with its High-tier authorization negatives. Bug
  // caught: a send that does not approve a pending lesson, does not reach the agent as a new
  // session's first message, or is not stored on the lesson; a second send of one lesson handed
  // over again; a stale version sent anyway; another user's session taking the owner's message, or
  // a refused target still approving the lesson.
  test('the owner sends a pending lesson to a new session once, and nowhere not theirs', async () => {
    const plan = await newPlan('Sent');
    const [id, staleId] = [
      idOf(textOf(await w.worker('record_lesson', lesson(plan, 1)))),
      idOf(textOf(await w.worker('record_lesson', lesson(plan, 2)))),
    ];
    const agentId = w.workerId;
    const send = (lessonId: number, body: Record<string, unknown>) =>
      h.api(w.user, 'POST', `${lessonUrl(lessonId)}/send`, body);
    const message = `Lesson approved ${crypto.randomUUID()}`;

    const sent = await send(id, {
      version: 1,
      target: { agentId, projectId: w.project },
      message,
    });
    expect(sent.status).toBe(200);
    expect(sent.json).toMatchObject({ status: 'approved', reviewedByKind: 'owner', version: 3 });
    const run = await untilRun((one) => one.prompt.startsWith(message));
    expect(sent.json.dispatchedSessionId).toBe(run.sessionId);
    expect(typeof sent.json.dispatchedAt).toBe('string');

    const again = await send(id, { version: 3, target: { sessionId: run.sessionId }, message });
    expect(again.status).toBe(409);
    expect(again.json.current).toMatchObject({ id, dispatchedSessionId: run.sessionId });

    const stale = await send(staleId, {
      version: 2,
      target: { agentId, projectId: null },
      message,
    });
    expect(stale.status).toBe(409);
    expect(stale.json.current).toMatchObject({ id: staleId, version: 1, dispatchedAt: null });

    const stranger = await h.newUser();
    const { default: Session } = await import('../database/models/Session');
    const theirSession = crypto.randomUUID();
    await Session.create({
      id: theirSession,
      accountId: await h.newAccount(stranger),
      userId: stranger,
    });
    const theirAgent = await h.newAgent(stranger, { name: 'Theirs' });
    const theirs = await h.api(stranger, 'POST', `${lessonUrl(id)}/send`, {
      version: 3,
      target: { agentId: theirAgent, projectId: null },
      message,
    });
    expect(theirs.status).toBe(404);
    for (const target of [{ sessionId: theirSession }, { agentId: theirAgent, projectId: null }]) {
      const refused = await send(staleId, { version: 1, target, message });
      expect(refused.status).toBe(404);
    }
    expect((await h.api(w.user, 'GET', lessonUrl(staleId))).json).toMatchObject({
      status: 'pending',
      version: 1,
      dispatchedAt: null,
    });
  });
});

describe('the retired create_plan tool', () => {
  const RETIRED = 'mcp__hub__create_plan';

  // An agent saved before the tool was removed, stored as the old endpoint stored it.
  const oldAgent = async (name: string): Promise<number> => {
    const { default: Agent } = await import('../database/models/Agent');
    const { default: AgentProject } = await import('../database/models/AgentProject');
    const agent = await Agent.create({
      userId: w.user,
      name,
      definition: `You are ${name}.`,
      defaultModel: 'haiku',
      defaultEffort: 'low',
      tools: ['Read', RETIRED, 'mcp__hub__create_task'],
    });
    await AgentProject.create({ agentId: agent.id, projectId: w.project, userId: w.user });
    return agent.id;
  };

  // High tier (data integrity: stored lists the owner has not cleaned yet). Bug caught: a stored
  // create_plan reaching a launch (as an unknown SDK tool, or a served hub tool), failing the
  // agent's read, or being accepted again on a save.
  test('an agent row holding it reads and launches without it, and a write naming it is refused with plan_start', async () => {
    const agentId = await oldAgent('Old');
    const socket = h.connect(w.user);
    await socket.opened;
    socket.send({ type: 'send', agentId, projectId: w.project, text: 'old agent run' });
    let run: (typeof runs)[number] | undefined;
    for (let waited = 0; run === undefined && waited < 5000; waited += 5) {
      run = runs.find((candidate) => candidate.prompt === 'old agent run');
      if (run === undefined) await Bun.sleep(5);
    }
    await socket.close();
    expect(run?.options.tools).toContain('Read');
    expect(run?.options.tools).not.toContain(RETIRED);
    expect(run?.options.hubTools?.names).toContain('mcp__hub__create_task');
    expect(run?.options.hubTools?.names).not.toContain(RETIRED);

    const read = await h.api(w.user, 'GET', `/api/v1/agents/${agentId}`);
    expect(read.status).toBe(200);
    expect(read.json.tools).toEqual(['Read', 'mcp__hub__create_task']);

    const body = {
      name: 'Old',
      definition: 'You are Old.',
      defaultModel: 'haiku',
      defaultEffort: 'low',
      tools: ['Read', RETIRED],
      ruleIds: [],
      runbookIds: [],
      roleIds: [],
      excludedRuleIds: [],
      excludedRunbookIds: [],
      projectIds: [w.project],
    };
    const refused = await h.api(w.user, 'PUT', `/api/v1/agents/${agentId}`, body);
    expect(refused.status).toBe(400);
    expect(refused.text).toContain('plan_start');
  });

  // High tier (data integrity). Bug caught: a pending change or a history snapshot made while the
  // tool existed failing to load, or approving it putting the retired name back on the agent.
  test('a change that holds it reads without it, and approving it does not write it back', async () => {
    const agentId = await oldAgent('Changed');
    const { default: LibraryChange } = await import('../database/models/LibraryChange');
    const fields = {
      name: 'Changed',
      description: null,
      definition: `You are Changed.`,
      defaultModel: 'haiku',
      defaultEffort: 'low',
      tools: ['Read', RETIRED, 'mcp__hub__create_task'],
      roleIds: [],
      ruleIds: [],
      runbookIds: [],
      projectIds: [w.project],
      excludedRuleIds: [],
      excludedRunbookIds: [],
      defaultWatch: 'task',
      boardScope: 'reach',
    };
    const change = await LibraryChange.create({
      userId: w.user,
      kind: 'agent',
      operation: 'update',
      targetId: agentId,
      base: fields,
      proposed: { ...fields, tools: ['Grep', 'Read', RETIRED, 'mcp__hub__create_task'] },
      changedFields: ['tools'],
      reason: 'Add Grep',
    });
    const detail = await h.api(w.user, 'GET', `/api/v1/library-changes/${change.id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.base.tools).toEqual(['Read', 'mcp__hub__create_task']);
    expect(detail.json.proposed.tools).toEqual(['Grep', 'Read', 'mcp__hub__create_task']);
    const approved = await h.api(w.user, 'POST', `/api/v1/library-changes/${change.id}/approve`);
    expect(approved.status).toBe(200);
    const { sequelize } = await import('../database/models');
    const [stored] = await sequelize.query<{ tools: Array<string> }>(
      `SELECT "tools" FROM "agents" WHERE "id" = ${agentId}`,
      { type: 'SELECT' as never },
    );
    expect(stored?.tools).toEqual(['Grep', 'Read', 'mcp__hub__create_task']);
  });
});

describe('High authz: dispatch_agent taskId (a worker finding "Card not found" for the card sent for; taskId granting a card the dispatcher cannot see, or more than that one)', () => {
  const made = async (title: string): Promise<number> =>
    Number(
      /#(\d+)/.exec(
        textOf(
          await w.lead('create_task', {
            title,
            projectId: w.project,
            verifyLenses: ['none'],
            verifyNoneReason: 'a fixture card',
          }),
        ),
      )?.[1],
    );

  const dispatchWorker = async (extra: Record<string, unknown>, text: string): Promise<ToolText> =>
    w.lead('dispatch_agent', { agentId: w.workerId, projectId: w.project, text, ...extra });

  const workerOf = async (result: ToolText): Promise<Call> => {
    const sessionId = /^sessionId: (\S+)$/m.exec(textOf(result))?.[1] ?? '';
    return toolsOf((await untilRun((candidate) => candidate.sessionId === sessionId)).options);
  };

  test('the worker sent for a card reads it, and nothing else of the lead', async () => {
    const [card, sibling] = [await made('Sent for'), await made('Sibling')];
    const sent = await workerOf(await dispatchWorker({ taskId: card }, 'card given'));
    expect(textOf(await sent('read_task', { id: card }))).toContain('Sent for');
    const refused = await sent('read_task', { id: sibling });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('Card not found');
  });

  test('a card the dispatcher cannot see, or another owner has, is refused', async () => {
    const { default: Task } = await import('../database/models/Task');
    const { default: Session } = await import('../database/models/Session');
    const unseen = (await Task.create({ userId: w.user, title: 'Unseen' })).id;
    const other = await h.newUser();
    const theirs = (await Task.create({ userId: other, title: 'Theirs' })).id;
    const before = await Session.count({ where: { userId: w.user } });
    for (const taskId of [unseen, theirs, 999_999_999]) {
      const refused = await dispatchWorker({ taskId }, 'refused');
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain('Card not found');
    }
    expect(await Session.count({ where: { userId: w.user } })).toBe(before);
  });

  test('High authz: a new agent started with no card is refused naming create_task and the throwaway and catch-all dodges, and no session starts', async () => {
    const { default: Session } = await import('../database/models/Session');
    const before = await Session.count({ where: { userId: w.user } });
    const refused = await dispatchWorker({ noCard: true }, 'no card');
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('a new agent needs a card');
    expect(textOf(refused)).toContain('create_task');
    expect(textOf(refused)).toContain('throwaway card');
    expect(textOf(refused)).toContain('catch-all card');
    expect(await Session.count({ where: { userId: w.user } })).toBe(before);
  });

  test('High authz: a replacement started with no card is refused for the card, not for its other fields', async () => {
    const refused = await dispatchWorker(
      {
        noCard: true,
        replacesSessionId: 'not-a-session',
        handoff: { state: 'a', remaining: 'b', traps: 'c' },
      },
      'replace it',
    );
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('a new agent needs a card');
  });

  test('High authz: the card gate over-reaching: a new agent with a card still starts, and a continued session needs none', async () => {
    const card = await made('Started and continued');
    const started = await dispatchWorker({ taskId: card }, 'with a card');
    expect(started.isError).toBeUndefined();
    const session = /^sessionId: (\S+)$/m.exec(textOf(started))?.[1];
    const continued = await w.lead('dispatch_agent', { sessionId: session, text: 'more' });
    expect(continued.isError).toBeUndefined();
    expect(textOf(continued)).toContain(`sessionId: ${session}`);
  });

  test('taskId is only for a new agent', async () => {
    const card = await made('Continued');
    const session = /^sessionId: (\S+)$/m.exec(textOf(await dispatchWorker({}, 'start')))?.[1];
    const refused = await w.lead('dispatch_agent', {
      sessionId: session,
      text: 'more',
      taskId: card,
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('taskId is only for a new agent');
  });
});
