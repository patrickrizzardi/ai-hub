import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';

interface Run {
  sessionId: string;
  prompt: string;
  options: RunOptions;
}

const runs: Array<Run> = [];

const promptText = (prompt: Parameters<typeof startTurn>[0]): string =>
  typeof prompt === 'string' ? prompt : JSON.stringify(prompt);

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  runs.push({ sessionId: session.id, prompt: promptText(prompt), options });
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
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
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
let BoardPlan: typeof import('../database/models/BoardPlan').default;
let PlanSession: typeof import('../database/models/PlanSession').default;
let Task: typeof import('../database/models/Task').default;
let Lesson: typeof import('../database/models/Lesson').default;
let recordLesson: typeof import('../modules/board/lessons').recordLesson;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
  ({ default: BoardPlan } = await import('../database/models/BoardPlan'));
  ({ default: PlanSession } = await import('../database/models/PlanSession'));
  ({ default: Task } = await import('../database/models/Task'));
  ({ default: Lesson } = await import('../database/models/Lesson'));
  ({ recordLesson } = await import('../modules/board/lessons'));
});

afterAll(async () => {
  await h.stop();
});

const HOUR = 3_600_000;
const ago = (hours: number): Date => new Date(Date.now() - hours * HOUR);

interface World {
  user: number;
  agent: number;
  alpha: number;
  beta: number;
}

const newWorld = async (): Promise<World> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const alpha = await h.newProject(user, 'alpha');
  const beta = await h.newProject(user, 'beta');
  const agent = await h.newAgent(user, {
    name: 'Writer',
    tools: ['Read', 'mcp__hub__record_lesson'],
    projectIds: [alpha, beta],
  });
  return { user, agent, alpha, beta };
};

const troubledReview = (agent: number): Record<string, unknown> => ({
  kind: 'troubled',
  submittedAt: new Date().toISOString(),
  submittedByAgentId: agent,
  answers: {
    supposed: 'The export ships',
    happened: 'It was blocked once',
    causes: [
      {
        cause: 'A slow dependency',
        quote: 'the report API times out',
        source: '[card #1 event 2]',
      },
    ],
    sustain: [
      { item: 'Paged reads', quote: 'p95 212 ms at 40,112 rows', source: '[card #2 claim 1]' },
    ],
    improve: ['Ask for API limits at planning'],
  },
});

interface PlanSeed {
  title: string;
  projectId: number;
  finished?: boolean;
  review?: Record<string, unknown>;
  askedHoursAgo?: number;
  skipped?: boolean;
}

const newPlan = async (w: World, seed: PlanSeed): Promise<number> => {
  const plan = await BoardPlan.create({
    userId: w.user,
    title: seed.title,
    projectId: seed.projectId,
    ...(seed.review === undefined ? {} : { aar: seed.review as never }),
    ...(seed.askedHoursAgo === undefined ? {} : { aarStartedAt: ago(seed.askedHoursAgo) }),
    ...(seed.skipped === true ? { aarSkippedAt: new Date() } : {}),
  });
  await Task.create({
    userId: w.user,
    title: `card of ${seed.title}`,
    projectId: seed.projectId,
    planId: plan.id,
    status: seed.finished === false ? 'inProgress' : 'done',
  });
  return plan.id;
};

const newLesson = async (
  w: World,
  planId: number,
  name: string,
  aarItem?: { kind: 'cause' | 'sustain' | 'improve' | 'wentRight'; number: number },
): Promise<{ id: number; version: number }> => {
  const lesson = await recordLesson(
    w.user,
    { agentId: w.agent },
    {
      class: name,
      cause: 'The brief never named it',
      appliesWhen: 'A card removes something',
      changeTargetKind: 'planQuestion',
      changeTarget: 'What imports the thing being removed?',
      endState: 'Every removal card lists its importers',
      fromPlanId: planId,
      ...(aarItem === undefined ? {} : { aarItem }),
    },
  );
  return { id: lesson.id, version: lesson.version };
};

const newLeaderSession = async (w: World, planId: number): Promise<string> => {
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const sessionId = await dispatch({
    userId: w.user,
    agentId: w.agent,
    projectId: w.alpha,
    text: `planning run ${planId}`,
    attach: hubAttachOf,
  });
  await PlanSession.create({
    userId: w.user,
    sequence: 'rapid',
    status: 'committed',
    agentId: w.agent,
    sessionId,
    planId,
  });
  return sessionId;
};

const until = async <T>(find: () => T | undefined): Promise<T> => {
  for (;;) {
    const found = find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

type Result = { ok: boolean; error?: string; current?: { id: number } | null };

describe('GET /lesson-reviews', () => {
  test('Medium: a plan in two groups or a lesson under the wrong item (stuck by the clock, skipped plan, other users hidden)', async () => {
    const w = await newWorld();
    const stranger = await newWorld();
    await newPlan(stranger, { title: 'theirs', projectId: stranger.alpha, askedHoursAgo: 99 });

    const reviewed = await newPlan(w, {
      title: 'reviewed',
      projectId: w.alpha,
      review: troubledReview(w.agent),
      askedHoursAgo: 80,
    });
    const tied = await newLesson(w, reviewed, 'tied to cause 1', { kind: 'cause', number: 1 });
    const tiedToImprove = await newLesson(w, reviewed, 'tied to improve 1', {
      kind: 'improve',
      number: 1,
    });
    const untied = await newLesson(w, reviewed, 'old, tied to nothing');
    const parked = await newLesson(w, reviewed, 'the fourth, parked');
    const stuck = await newPlan(w, { title: 'stuck', projectId: w.beta, askedHoursAgo: 30 });
    const writing = await newPlan(w, { title: 'writing', projectId: w.beta, askedHoursAgo: 1 });
    const never = await newPlan(w, { title: 'never', projectId: w.alpha });
    const skipped = await newPlan(w, {
      title: 'skipped',
      projectId: w.alpha,
      askedHoursAgo: 90,
      skipped: true,
    });
    const stuckWithLesson = await newPlan(w, {
      title: 'stuck with a lesson',
      projectId: w.alpha,
      askedHoursAgo: 40,
    });
    await newLesson(w, stuckWithLesson, 'a lesson with no review to sit in');
    const running = await newPlan(w, { title: 'running', projectId: w.alpha, finished: false });
    const decided = await newLesson(w, running, 'rejected already');
    await h.api(w.user, 'POST', '/api/v1/lessons/reject', {
      lessons: [{ id: decided.id, version: decided.version }],
      reason: 'duplicate',
    });

    const view = (await h.api(w.user, 'GET', '/api/v1/lesson-reviews')).json;
    expect(view.stuckAfterMs).toBe(24 * HOUR);
    const idsOf = (group: string): Array<number> =>
      view.groups[group].map((entry: { plan: { id: number } }) => entry.plan.id);
    expect(idsOf('toDecide')).toEqual([stuckWithLesson, reviewed]);
    expect(idsOf('reviewStuck')).toEqual([stuck]);
    expect(idsOf('reviewBeingWritten')).toEqual([writing]);
    expect(idsOf('closedNeverReviewed')).toEqual([skipped, never]);
    expect(idsOf('allDecided')).toEqual([running]);

    const [first] = view.groups.toDecide;
    expect(first.plan).toMatchObject({ state: 'stuck', leaderAgentId: null });
    expect(first.review).toBeNull();
    expect(first.unlinked).toHaveLength(1);

    const entry = view.groups.toDecide[1];
    expect(entry.plan).toMatchObject({ id: reviewed, state: 'reviewed' });
    expect(entry.review.kind).toBe('troubled');
    expect(entry.review.sections.map((section: { kind: string }) => section.kind)).toEqual([
      'cause',
      'sustain',
      'improve',
    ]);
    const lessonIds = (kind: string): Array<Array<number>> =>
      entry.review.sections
        .find((section: { kind: string }) => section.kind === kind)
        .items.map((item: { lessons: Array<{ id: number }> }) =>
          item.lessons.map((lesson) => lesson.id),
        );
    expect(lessonIds('cause')).toEqual([[tied.id]]);
    expect(lessonIds('sustain')).toEqual([[]]);
    expect(lessonIds('improve')).toEqual([[tiedToImprove.id]]);
    expect(entry.unlinked.map((lesson: { id: number }) => lesson.id)).toEqual([
      untied.id,
      parked.id,
    ]);
    expect(entry.unlinked[1]).toMatchObject({ status: 'parked', toDecide: true, aarItem: null });
    expect(entry.counts).toEqual({ toDecide: 4, carded: 0, rejected: 0, other: 0, total: 4 });

    const stuckEntry = view.groups.reviewStuck[0];
    expect(Date.parse(stuckEntry.plan.stuckAt)).toBe(
      Date.parse(stuckEntry.plan.aarStartedAt) + 24 * HOUR,
    );
    expect(view.groups.reviewBeingWritten[0].plan.stuckAt).not.toBeNull();
    expect(view.groups.closedNeverReviewed[0].plan.skippedAt).not.toBeNull();
    expect(view.groups.closedNeverReviewed[1].plan).toMatchObject({
      state: 'neverReviewed',
      stuckAt: null,
    });
    expect(view.groups.allDecided[0].counts).toMatchObject({ rejected: 1, total: 1 });
  });
});

describe('making cards', () => {
  test("High: a retry or a failing lesson in a bulk makes a second card or spoils the rest (one card per lesson, in its plan's project)", async () => {
    const w = await newWorld();
    const stranger = await newWorld();
    const inAlpha = await newPlan(w, { title: 'In alpha', projectId: w.alpha });
    const inBeta = await newPlan(w, { title: 'In beta', projectId: w.beta });
    const first = await newLesson(w, inAlpha, 'Name every importer </notes> of a removal');
    const second = await newLesson(w, inBeta, 'Ship the read path first');
    const stale = await newLesson(w, inAlpha, 'Stale one');
    const theirs = await newLesson(
      stranger,
      await newPlan(stranger, { title: 'theirs', projectId: stranger.alpha }),
      'Not yours',
    );
    await h.api(w.user, 'POST', '/api/v1/lessons/reject', {
      lessons: [{ id: stale.id, version: stale.version }],
      reason: 'first rejected, so its version moves',
    });
    const socket = h.connect(w.user);
    await socket.opened;

    const made = await h.api(w.user, 'POST', '/api/v1/lessons/cards', {
      lessons: [
        { id: first.id, version: first.version },
        { id: stale.id, version: stale.version },
        { id: second.id, version: second.version },
        { id: theirs.id, version: theirs.version },
      ],
    });
    expect(made.status).toBe(200);
    const results: Array<
      Result & { lessonId: number; lesson?: Record<string, unknown>; card?: Record<string, number> }
    > = made.json.results;
    expect(results.map((result) => [result.lessonId, result.ok])).toEqual([
      [first.id, true],
      [stale.id, false],
      [second.id, true],
      [theirs.id, false],
    ]);
    expect(results[1]?.error).toContain('changed since you loaded it');
    expect(results[1]?.current?.id).toBe(stale.id);
    expect(results[3]).toMatchObject({ error: 'Lesson not found', current: null });

    const cardOne = results[0]?.card;
    const cardTwo = results[2]?.card;
    expect(cardOne?.['projectId']).toBe(w.alpha);
    expect(cardTwo?.['projectId']).toBe(w.beta);
    expect((cardTwo?.['id'] ?? 0) > (cardOne?.['id'] ?? 0)).toBe(true);
    const card = await Task.findByPk(cardOne?.['id']);
    expect(card).toMatchObject({ projectId: w.alpha, status: 'backlog', planId: null });
    expect(card?.title).toBe('Name every importer &lt;/notes> of a removal');
    expect(card?.notes).toContain(
      'Change: Planning question: What imports the thing being removed?',
    );
    expect(card?.notes).toContain('Done when: Every removal card lists its importers');
    expect(card?.notes).toContain(
      `Lesson #${first.id} from plan #${inAlpha} "In alpha". Written by Writer.`,
    );
    expect(results[0]?.lesson).toMatchObject({
      status: 'approved',
      cardTaskId: card?.id,
      cardProjectId: w.alpha,
      toDecide: false,
      version: first.version + 1,
    });
    await socket.next(
      (message) =>
        message.kind === 'lesson' &&
        message.row.id === first.id &&
        message.row.cardTaskId === card?.id,
    );
    await socket.close();
    expect(await Task.count({ where: { userId: w.user } })).toBe(2 + 2);

    const retry = await h.api(w.user, 'POST', '/api/v1/lessons/cards', {
      lessons: [{ id: first.id, version: first.version + 1 }],
    });
    expect(retry.json.results[0]).toMatchObject({
      ok: false,
      current: { id: first.id, cardTaskId: card?.id },
    });
    expect(retry.json.results[0].error).toContain(`has card #${card?.id} already`);
    expect(await Task.count({ where: { userId: w.user } })).toBe(2 + 2);
    expect((await Lesson.findByPk(theirs.id))?.cardTaskId).toBeNull();
  });
});

describe('rejecting and reopening', () => {
  test('High: a reject that is not undone exactly (a parked lesson reopens parked with its reason, a carded lesson is refused)', async () => {
    const w = await newWorld();
    const plan = await newPlan(w, { title: 'p', projectId: w.alpha });
    const pending = await newLesson(w, plan, 'pending one');
    const parkedLessons = [
      await newLesson(w, plan, 'second'),
      await newLesson(w, plan, 'third'),
      await newLesson(w, plan, 'fourth, parked'),
    ];
    const parked = parkedLessons[2];
    if (parked === undefined) throw new Error('four lessons');
    const parkedReason = (await Lesson.findByPk(parked.id))?.statusReason;
    expect(parkedReason).toContain('already had 3 lessons');
    const carded = await newLesson(w, plan, 'carded');
    await h.api(w.user, 'POST', '/api/v1/lessons/cards', {
      lessons: [{ id: carded.id, version: carded.version }],
    });

    const rejected = await h.api(w.user, 'POST', '/api/v1/lessons/reject', {
      lessons: [
        { id: pending.id, version: pending.version },
        { id: parked.id, version: parked.version },
        { id: carded.id, version: carded.version + 1 },
      ],
      reason: 'Said already',
    });
    const [rejectedPending, rejectedParked, refusedCarded] = rejected.json.results;
    expect(rejectedPending.lesson).toMatchObject({
      status: 'archived',
      statusReason: 'Said already',
      reopensTo: 'pending',
      toDecide: false,
    });
    expect(rejectedParked.lesson).toMatchObject({ status: 'archived', reopensTo: 'parked' });
    expect(refusedCarded).toMatchObject({ ok: false, current: { id: carded.id } });
    expect(refusedCarded.error).toContain('cannot take this move');

    const reopened = await h.api(w.user, 'POST', '/api/v1/lessons/reopen', {
      lessons: [
        { id: pending.id, version: rejectedPending.lesson.version },
        { id: parked.id, version: rejectedParked.lesson.version },
      ],
    });
    expect(reopened.json.results[0].lesson).toMatchObject({
      status: 'pending',
      statusReason: null,
      reopensTo: null,
      toDecide: true,
    });
    expect(reopened.json.results[1].lesson).toMatchObject({
      status: 'parked',
      statusReason: parkedReason,
      toDecide: true,
    });
    const row = await Lesson.findByPk(parked.id);
    expect(row).toMatchObject({ reviewedByKind: null, rejectedFromStatus: null });

    const second = parkedLessons[0];
    if (second === undefined) throw new Error('four lessons');
    await Lesson.update(
      { status: 'archived', statusReason: 'archived by a lead', reviewedByKind: 'agent' },
      { where: { id: second.id } },
    );
    const byLead = await h.api(w.user, 'POST', '/api/v1/lessons/reopen', {
      lessons: [{ id: second.id, version: second.version }],
    });
    expect(byLead.json.results[0].ok).toBe(false);
    expect(byLead.json.results[0].error).toContain('PATCH to approved');

    const again = await h.api(w.user, 'POST', '/api/v1/lessons/reject', {
      lessons: [{ id: pending.id, version: reopened.json.results[0].lesson.version }],
      reason: 'No',
    });
    const patched = await h.api(w.user, 'PATCH', `/api/v1/lessons/${pending.id}`, {
      version: again.json.results[0].lesson.version,
      status: 'approved',
    });
    expect(patched.status).toBe(200);
    expect(patched.json).toMatchObject({ status: 'approved', reopensTo: null, toDecide: true });
  });

  test('Medium: a malformed bulk answers 400 instead of per-item results', async () => {
    const w = await newWorld();
    const item = { id: 1, version: 1 };
    const post = async (path: string, body: unknown): Promise<number> =>
      (await h.api(w.user, 'POST', path, body)).status;
    expect(await post('/api/v1/lessons/cards', { lessons: [] })).toBe(400);
    expect(await post('/api/v1/lessons/cards', { lessons: [item, item] })).toBe(400);
    expect(await post('/api/v1/lessons/reject', { lessons: [item] })).toBe(400);
    expect(await post('/api/v1/lesson-reviews/ask', { planIds: [] })).toBe(400);
    expect(await post('/api/v1/lesson-reviews/skip', { planIds: [1, 1] })).toBe(400);
  });
});

describe('asking and skipping a review', () => {
  test('Medium: ask again that misses the leader or moves the clock when it fails, and skip or unskip that does not move the plan', async () => {
    const w = await newWorld();
    const stranger = await newWorld();
    const stuck = await newPlan(w, { title: 'stuck', projectId: w.alpha, askedHoursAgo: 48 });
    const leader = await newLeaderSession(w, stuck);
    const noLeader = await newPlan(w, {
      title: 'no leader',
      projectId: w.alpha,
      askedHoursAgo: 48,
    });
    const open = await newPlan(w, {
      title: 'open',
      projectId: w.alpha,
      askedHoursAgo: 48,
      finished: false,
    });
    const reviewed = await newPlan(w, {
      title: 'reviewed',
      projectId: w.alpha,
      review: troubledReview(w.agent),
    });
    const theirs = await newPlan(stranger, {
      title: 'theirs',
      projectId: stranger.alpha,
      askedHoursAgo: 48,
    });
    const socket = h.connect(w.user);
    await socket.opened;

    const asked = await h.api(w.user, 'POST', '/api/v1/lesson-reviews/ask', {
      planIds: [stuck, noLeader, open, reviewed, theirs],
    });
    expect(asked.status).toBe(200);
    const results: Array<Result & { planId: number; plan?: Record<string, unknown> }> =
      asked.json.results;
    expect(results.map((result) => [result.planId, result.ok])).toEqual([
      [stuck, true],
      [noLeader, false],
      [open, false],
      [reviewed, false],
      [theirs, false],
    ]);
    expect(results[1]?.error).toContain('no live planning session');
    expect(results[2]?.error).toContain('still has open cards');
    expect(results[3]?.error).toContain('has its review already');
    expect(results[4]?.error).toBe(`Plan ${theirs} not found`);
    expect(results[0]?.plan).toMatchObject({
      group: 'reviewBeingWritten',
      plan: { id: stuck, state: 'beingWritten', leaderAgentId: w.agent },
    });
    const sent = await until(() =>
      runs.find(
        (run) => run.sessionId === leader && run.prompt.includes('after action review begins'),
      ),
    );
    expect(sent.prompt).toContain(`plan #${stuck} "stuck"`);
    expect(
      Date.now() - ((await BoardPlan.findByPk(stuck))?.aarStartedAt?.getTime() ?? 0),
    ).toBeLessThan(HOUR);
    expect((await BoardPlan.findByPk(noLeader))?.aarStartedAt?.getTime()).toBeLessThan(
      Date.now() - 47 * HOUR,
    );
    await socket.next(
      (message) =>
        message.kind === 'planReview' &&
        message.row.plan.id === stuck &&
        message.row.plan.state === 'beingWritten',
    );

    const skipped = await h.api(w.user, 'POST', '/api/v1/lesson-reviews/skip', {
      planIds: [noLeader, reviewed, theirs],
    });
    expect(skipped.json.results[0]).toMatchObject({
      ok: true,
      plan: { group: 'closedNeverReviewed', plan: { state: 'neverReviewed' } },
    });
    expect(skipped.json.results[0].plan.plan.skippedAt).not.toBeNull();
    expect(skipped.json.results[1].error).toContain('nothing to skip');
    expect(skipped.json.results[2].ok).toBe(false);
    await socket.next(
      (message) => message.kind === 'planReview' && message.row.plan.id === noLeader,
    );
    await socket.close();

    const undone = await h.api(w.user, 'POST', '/api/v1/lesson-reviews/unskip', {
      planIds: [noLeader],
    });
    expect(undone.json.results[0]).toMatchObject({
      ok: true,
      plan: { group: 'reviewStuck', plan: { state: 'stuck', skippedAt: null } },
    });
    expect((await BoardPlan.findByPk(noLeader))?.aarSkippedAt).toBeNull();
  });
});

describe('record_lesson names the review item', () => {
  type Recorder = (input: Record<string, unknown>) => Promise<ToolText>;

  test('Medium: a lesson stored against a review item that does not exist', async () => {
    const w = await newWorld();
    const plan = await newPlan(w, { title: 'p', projectId: w.alpha });
    const unreviewed = await newPlan(w, { title: 'q', projectId: w.alpha });
    await BoardPlan.update({ aar: troubledReview(w.agent) as never }, { where: { id: plan } });
    const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
    const sessionId = await dispatch({
      userId: w.user,
      agentId: w.agent,
      projectId: w.alpha,
      text: 'recording run',
      attach: hubAttachOf,
    });
    const run = await until(() => runs.find((candidate) => candidate.sessionId === sessionId));
    const definition = (run.options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === 'record_lesson',
    );
    if (definition === undefined) throw new Error('the run has no record_lesson');
    const record: Recorder = async (input) =>
      (await definition.handler(input, { signal: new AbortController().signal })) as ToolText;
    const text = (result: ToolText): string => result.content.map((part) => part.text).join('\n');
    const base = {
      class: 'A class of problem',
      cause: 'Why',
      appliesWhen: 'When',
      changeTargetKind: 'rule',
      changeTarget: 'A rule',
      endState: 'Checked',
    };

    const stored = await record({
      ...base,
      fromPlanId: plan,
      aarItem: { kind: 'sustain', number: 1 },
    });
    expect(stored.isError).not.toBe(true);
    const id = Number(/Lesson (\d+)/.exec(text(stored))?.[1]);
    expect(await Lesson.findByPk(id)).toMatchObject({ aarItemKind: 'sustain', aarItemNumber: 1 });

    const missing = await record({
      ...base,
      fromPlanId: plan,
      aarItem: { kind: 'cause', number: 2 },
    });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain('has no cause item 2');
    expect(text(missing)).toContain('cause 1: A slow dependency');
    const wentRight = await record({
      ...base,
      fromPlanId: plan,
      aarItem: { kind: 'wentRight', number: 1 },
    });
    expect(wentRight.isError).toBe(true);
    const noReview = await record({
      ...base,
      fromPlanId: unreviewed,
      aarItem: { kind: 'cause', number: 1 },
    });
    expect(noReview.isError).toBe(true);
    expect(text(noReview)).toContain('no stored review yet');
    expect(await Lesson.count({ where: { userId: w.user } })).toBe(1);

    const tied = await record({ ...base, fromPlanId: unreviewed });
    expect(tied.isError).not.toBe(true);
  });
});
