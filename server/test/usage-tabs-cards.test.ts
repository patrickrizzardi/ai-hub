import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import type { TaskStatus } from '../../shared/validation/Board';
import type { UsageRangeName } from '../../shared/validation/UsageStats';
import {
  hubRun,
  move,
  newSession,
  newTask,
  STRANGER,
  seedStranger,
  spend,
  sql,
  verify,
  newWorld as worldOf,
} from './usageWorld';
import type { World } from './usageWorld';

/*
 * The Usage page's Quality and Waiting tabs (shared/validation/UsageCards.ts): each definition at its
 * boundaries, through the modules at a fixed time, then both endpoints through the real HTTP layer.
 *
 * High tier: these figures are the owner's verdict on his agents' definitions and on where cards
 * wait on him, so a card counted on the wrong account, a block put on the wrong party or a status
 * time that does not add up reads as a true finding; another user's account must never be readable.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// A Wednesday. With no weekly report, `week` is the 7 days up to it.
const NOW = new Date('2026-11-11T16:00:00.000Z');
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const after = (date: Date, ms: number): Date => new Date(date.getTime() + ms);

const newWorld = async (): Promise<World> => worldOf(h);

const boundsOf = async (world: World, range: UsageRangeName) => {
  const { resolveRange } = await import('../modules/usageStats/range');
  return resolveRange(world.accountId, range, 'UTC', NOW);
};

const quality = async (world: World, range: UsageRangeName = 'all') => {
  const { usageQuality } = await import('../modules/usageStats/quality');
  return usageQuality(world.userId, await boundsOf(world, range), NOW);
};

const waiting = async (world: World, range: UsageRangeName = 'all') => {
  const { usageWaiting } = await import('../modules/usageStats/waiting');
  return usageWaiting(world.userId, await boundsOf(world, range), NOW);
};

interface Round {
  verdict: 'pass' | 'fail' | 'none' | null;
  findings?: Array<string>;
  // when the verifier run started; it gives its verdict half an hour later
  at: Date;
  reviewer?: number;
}

/*
 * A card the worker session took into inProgress at `start`, spending `tokens` on it a minute in,
 * then reviewed in `rounds` (round n is the nth entry) by `reviewer`'s runs, each spending 100
 * tokens. Its status and failed rounds are as given.
 */
const reviewedCard = async (
  world: World,
  card: {
    worker: string;
    reviewer: number;
    start: Date;
    tokens: number;
    rounds: Array<Round>;
    status: TaskStatus;
    failed: number;
    blockedBy?: 'lead' | 'patrick';
    title?: string;
  },
): Promise<number> => {
  const task = await newTask(world, card.title ?? `card ${crypto.randomUUID()}`, {
    status: card.status,
    failed: card.failed,
    createdAt: card.start,
    ...(card.blockedBy === undefined ? {} : { blockedBy: card.blockedBy }),
  });
  await move(world, task, 'inProgress', { by: card.worker, from: 'queued', at: card.start });
  await spend(world, card.worker, after(card.start, MINUTE), card.tokens);
  const firstReview = card.rounds[0]?.at;
  if (firstReview !== undefined) {
    await move(world, task, 'needsReview', { by: card.worker, at: firstReview });
  }
  for (const [index, round] of card.rounds.entries()) {
    const session = await newSession(world, round.reviewer ?? card.reviewer);
    await spend(world, session, after(round.at, MINUTE), 100);
    await verify(world, task, session, {
      agent: round.reviewer ?? card.reviewer,
      round: index + 1,
      verdict: round.verdict,
      findings: round.findings ?? [],
      at: round.at,
      decidedAt: after(round.at, 30 * MINUTE),
    });
  }
  return task;
};

describe('Quality', () => {
  /*
   * Two done cards, one passing its first round and one its second, and a third first reviewed in
   * the range before. Bug caught: first pass read from rounds rather than failed rounds, by round
   * 2 excluding the second-round pass, the review-to-pass time measured to the last round or to
   * done rather than the round that passed, a card counted in the range of a later review, the
   * lens's rounds counting every round rather than those up to its pass, or its tokens read from
   * the worker.
   */
  test('first pass against a second-round pass, per worker and per lens', async () => {
    const world = await newWorld();
    const coder = await h.newAgent(world.userId, { name: 'coder' });
    const reviewer = await h.newAgent(world.userId, { name: 'checker' });
    const worker = await newSession(world, coder);
    await reviewedCard(world, {
      worker,
      reviewer,
      start: ago(30 * HOUR),
      tokens: 1000,
      rounds: [{ verdict: 'pass', at: ago(29 * HOUR) }],
      status: 'done',
      failed: 0,
    });
    await reviewedCard(world, {
      worker,
      reviewer,
      start: ago(20 * HOUR),
      tokens: 3000,
      rounds: [
        { verdict: 'fail', findings: ['No test', 'No docs'], at: ago(19 * HOUR) },
        { verdict: 'pass', at: ago(17 * HOUR) },
      ],
      status: 'done',
      failed: 1,
    });
    await reviewedCard(world, {
      worker,
      reviewer,
      start: ago(9 * DAY),
      tokens: 10,
      rounds: [{ verdict: 'pass', at: ago(8 * DAY) }],
      status: 'done',
      failed: 0,
    });
    const answer = await quality(world, 'week');
    expect(answer.tiles).toEqual({
      firstPass: { value: 0.5, previous: 1 },
      done: { value: 2, previous: 1 },
      roundsPerTask: { value: 1.5, previous: 1 },
      findingsPerTask: { value: 1, previous: 0 },
      reviewToPassSecs: { value: 1800, previous: 1800 },
    });
    const [row] = answer.workers;
    expect([answer.workers.length, row?.name, row?.tasks, row?.done]).toEqual([1, 'coder', 2, 2]);
    expect([row?.firstPass, row?.byRound2]).toEqual([0.5, 1]);
    expect(row?.rounds).toEqual({ avg: 1.5, median: 1, p95: 2 });
    expect(row?.findings).toEqual({ total: 2, perTask: { avg: 1, median: 0, p95: 2 } });
    expect(row?.toPassSecs).toEqual({ avg: 5400, median: 1800, p95: 9000 });
    expect(row?.workerTokens).toEqual({
      total: 4000,
      perTask: { avg: 2000, median: 1000, p95: 3000 },
    });
    expect(row?.cards.map((card) => card.rounds)).toEqual([2, 1]);
    const [lens] = answer.reviewers;
    expect(lens).toMatchObject({
      lens: 'code',
      agents: ['checker'],
      runs: 3,
      finished: 3,
      findings: 2,
      foundAny: 1 / 3,
      rounds: 1.5,
      inRound1: 1,
      tokens: 300,
      tokensPerFinding: 150,
      common: [
        { text: 'No docs', times: 1 },
        { text: 'No test', times: 1 },
      ],
    });
    expect(lens?.perRun).toBeCloseTo(2 / 3, 10);
  });

  /*
   * One card still in review and one past the review loop, waiting on the owner. Bug caught: a card
   * not done counted in the first-pass rate's whole (or as a pass), a missing pass time read as 0,
   * a card waiting on the owner before the loop gave out counted as needing him, or a 'none' run's
   * reason counted as a finding or the run counted as finished (it reviewed nothing, so it would
   * dilute findings per run and the share that found something).
   */
  test('cards not done yet', async () => {
    const world = await newWorld();
    const coder = await h.newAgent(world.userId, { name: 'coder' });
    const reviewer = await h.newAgent(world.userId, { name: 'checker' });
    const worker = await newSession(world, coder);
    const fail = (at: Date): Round => ({ verdict: 'fail', findings: ['Wrong'], at });
    await reviewedCard(world, {
      worker,
      reviewer,
      start: ago(10 * HOUR),
      tokens: 10,
      rounds: [fail(ago(9 * HOUR)), fail(ago(8 * HOUR)), fail(ago(7 * HOUR))],
      status: 'blocked',
      blockedBy: 'patrick',
      failed: 3,
      title: 'escalated',
    });
    await reviewedCard(world, {
      worker,
      reviewer,
      start: ago(6 * HOUR),
      tokens: 10,
      rounds: [
        { verdict: 'none', findings: ['The session could not start'], at: ago(5 * HOUR) },
        { verdict: null, at: ago(4 * HOUR) },
      ],
      status: 'inReview',
      failed: 0,
      title: 'reviewing',
    });
    await reviewedCard(world, {
      worker,
      reviewer,
      start: ago(3 * HOUR),
      tokens: 10,
      rounds: [fail(ago(2 * HOUR))],
      status: 'blocked',
      blockedBy: 'patrick',
      failed: 1,
      title: 'asked early',
    });
    const answer = await quality(world);
    expect(answer.tiles.firstPass.value).toBeNull();
    expect(answer.tiles.done.value).toBe(0);
    expect(answer.tiles.reviewToPassSecs.value).toBeNull();
    const [row] = answer.workers;
    expect([row?.tasks, row?.done, row?.firstPass, row?.byRound2, row?.toPassSecs]).toEqual([
      3,
      0,
      null,
      null,
      null,
    ]);
    expect(row?.needsOwner).toBe(1);
    expect(row?.findings.total).toBe(4);
    expect(row?.cards.map((card) => [card.title, card.waitsOnOwner])).toEqual([
      ['escalated', true],
      ['reviewing', false],
      ['asked early', true],
    ]);
    expect([answer.reviewers[0]?.runs, answer.reviewers[0]?.finished]).toEqual([6, 4]);
    expect(answer.reviewers[0]?.findings).toBe(4);
    expect([answer.reviewers[0]?.perRun, answer.reviewers[0]?.foundAny]).toEqual([1, 1]);
  });

  /*
   * Bug caught: a spread over one value that differs from the value (an interpolated percentile, or
   * an average over the wrong count).
   */
  test('a worker with one task', async () => {
    const world = await newWorld();
    const coder = await h.newAgent(world.userId, { name: 'coder' });
    const reviewer = await h.newAgent(world.userId, { name: 'checker' });
    await reviewedCard(world, {
      worker: await newSession(world, coder),
      reviewer,
      start: ago(10 * HOUR),
      tokens: 700,
      rounds: [
        { verdict: 'fail', findings: ['A', 'B', 'C'], at: ago(9 * HOUR) },
        { verdict: 'pass', at: ago(8 * HOUR) },
      ],
      status: 'done',
      failed: 1,
    });
    const [row] = (await quality(world)).workers;
    expect(row?.rounds).toEqual({ avg: 2, median: 2, p95: 2 });
    expect(row?.findings).toEqual({ total: 3, perTask: { avg: 3, median: 3, p95: 3 } });
    expect(row?.toPassSecs).toEqual({ avg: 5400, median: 5400, p95: 5400 });
    expect(row?.workerTokens).toEqual({ total: 700, perTask: { avg: 700, median: 700, p95: 700 } });
  });

  /*
   * One reviewer raises the same finding twice against one worker's cards and once against
   * another's; a second reviewer raises it once against the first worker. Bug caught: groups keyed
   * on the text alone (or without the worker), a single raise shown as recurring, or another
   * finding's text counted in.
   */
  test('a finding recurs per reviewer and worker', async () => {
    const world = await newWorld();
    const first = await h.newAgent(world.userId, { name: 'first' });
    const second = await h.newAgent(world.userId, { name: 'second' });
    const checker = await h.newAgent(world.userId, { name: 'checker' });
    const other = await h.newAgent(world.userId, { name: 'other' });
    const raise = async (worker: number, reviewer: number, start: Date, text: string) =>
      reviewedCard(world, {
        worker: await newSession(world, worker),
        reviewer,
        start,
        tokens: 10,
        rounds: [{ verdict: 'fail', findings: [text], at: after(start, HOUR) }],
        status: 'blocked',
        failed: 1,
      });
    await raise(first, checker, ago(30 * HOUR), 'No error handling');
    await raise(first, checker, ago(20 * HOUR), 'No error handling');
    await raise(second, checker, ago(10 * HOUR), 'No error handling');
    await raise(first, other, ago(8 * HOUR), 'No error handling');
    await raise(first, checker, ago(6 * HOUR), 'No error handling.');
    const { recurring } = await quality(world);
    expect(
      recurring.map((group) => [group.text, group.reviewer.name, group.worker.name, group.times]),
    ).toEqual([['No error handling', 'checker', 'first', 2]]);
    expect([recurring[0]?.tasks, recurring[0]?.raised.length]).toEqual([2, 2]);
    expect([recurring[0]?.firstAt, recurring[0]?.lastAt]).toEqual([
      after(ago(29 * HOUR), 30 * MINUTE).toISOString(),
      after(ago(19 * HOUR), 30 * MINUTE).toISOString(),
    ]);
  });

  /*
   * Raises either side of the boundary between the last two weeks, one before the four weeks, and
   * an approved definition change of the worker after the first raise (with a rejected one and a
   * rule change beside it). Bug caught: a raise at the boundary counted in the earlier week, the
   * weeks cut to the range, the history on `week` not reaching back four weeks (or reaching past
   * them), the change figure's halves swapped, or the marker read from a rejected change or another
   * kind's.
   */
  test('per-week counts across a week boundary, the change and the definition marker', async () => {
    const world = await newWorld();
    const coder = await h.newAgent(world.userId, { name: 'coder' });
    const checker = await h.newAgent(world.userId, { name: 'checker' });
    const at = async (decided: Date) =>
      reviewedCard(world, {
        worker: await newSession(world, coder),
        reviewer: checker,
        start: new Date(decided.getTime() - 90 * MINUTE),
        tokens: 10,
        rounds: [
          {
            verdict: 'fail',
            findings: ['Missing test'],
            at: new Date(decided.getTime() - 30 * MINUTE),
          },
        ],
        status: 'blocked',
        failed: 1,
      });
    await at(ago(40 * DAY));
    await at(ago(20 * DAY));
    await at(new Date(ago(7 * DAY).getTime() - 1));
    await at(ago(7 * DAY));
    await at(ago(HOUR));
    const change = async (status: string, kind: string, decided: Date, reason: string) =>
      sql(
        `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "targetId", "base",
           "proposed", "changedFields", "reason", "status", "createdAt", "decidedAt")
         VALUES ($1, $2, 'update', $3, '{}', '{}', '{definition}', $4, $5, $6, $6)`,
        [world.userId, kind, coder, reason, status, decided],
      );
    await change('approved', 'agent', ago(3 * DAY), 'Write the test first');
    await change('rejected', 'agent', ago(2 * DAY), 'Rejected words');
    await change('approved', 'rule', ago(DAY), 'A rule');
    const [all] = (await quality(world)).recurring;
    expect([all?.times, all?.perWeek, all?.change]).toEqual([5, [0, 1, 1, 2], 2]);
    expect(all?.definitionChange).toEqual({
      at: ago(3 * DAY).toISOString(),
      reason: 'Write the test first',
    });
    const [week] = (await quality(world, 'week')).recurring;
    expect([week?.times, week?.perWeek, week?.raised.length]).toEqual([2, [0, 1, 1, 2], 4]);
    expect(all?.raised.length).toBe(5);
  });

  /*
   * The card's worker spends 100 tokens of it on the first account and 300 on the second, and a
   * card no worker spent on. Bug caught: a card counted on the account it was first or last worked
   * on, on both, or (with no worker usage) on none, or its worker's tokens cut to one account.
   */
  test('a card worked on two accounts belongs to the one with most of its tokens', async () => {
    const first = await newWorld();
    const second: World = { userId: first.userId, accountId: await h.newAccount(first.userId) };
    const coder = await h.newAgent(first.userId, { name: 'coder' });
    const reviewer = await h.newAgent(first.userId, { name: 'checker' });
    const worker = await newSession(first, coder);
    const start = ago(10 * HOUR);
    await reviewedCard(first, {
      worker,
      reviewer,
      start,
      tokens: 100,
      rounds: [{ verdict: 'pass', at: ago(8 * HOUR) }],
      status: 'done',
      failed: 0,
    });
    await spend(second, worker, after(start, 2 * MINUTE), 300);
    const idle = await newTask(first, 'nobody worked it', {
      status: 'queued',
      createdAt: ago(HOUR),
    });
    await move(first, idle, 'queued', { by: null, at: ago(HOUR) });
    const [onFirst, onSecond] = await Promise.all([quality(first), quality(second)]);
    expect([onFirst.workers.length, onSecond.workers[0]?.workerTokens.total]).toEqual([0, 400]);
    const [waitFirst, waitSecond] = await Promise.all([waiting(first), waiting(second)]);
    expect([waitFirst.noWorker?.cards, waitFirst.workers.length]).toEqual([1, 0]);
    expect([waitSecond.noWorker, waitSecond.workers[0]?.cards]).toEqual([null, 1]);
  });

  /*
   * The worker's last turn sends the card to review and its usage row, on the second account, is
   * written a minute after the move, inside the turn's run. Bug caught (shipped): the card's account
   * and its worker tokens reading the row's instant alone, so the turn that finished the card counts
   * for no card, the card stays on the first account, and its worker tokens fall short; or the two
   * using a different rule from the Tasks lens.
   */
  test("the turn that sends its card to review counts in the card's account and worker tokens", async () => {
    const first = await newWorld();
    const second: World = { userId: first.userId, accountId: await h.newAccount(first.userId) };
    const coder = await h.newAgent(first.userId, { name: 'coder' });
    const reviewer = await h.newAgent(first.userId, { name: 'checker' });
    const worker = await newSession(first, coder);
    const start = ago(10 * HOUR);
    const review = after(start, 20 * MINUTE);
    await hubRun(first, worker, {
      startedAt: after(start, 10 * MINUTE),
      endedAt: after(review, MINUTE),
      outcome: 'finished',
    });
    await reviewedCard(first, {
      worker,
      reviewer,
      start,
      tokens: 100,
      rounds: [{ verdict: 'pass', at: review }],
      status: 'done',
      failed: 0,
    });
    await spend(second, worker, after(review, MINUTE), 300);
    const [onFirst, onSecond] = await Promise.all([quality(first), quality(second)]);
    expect([onFirst.workers.length, onSecond.workers[0]?.workerTokens.total]).toEqual([0, 400]);
  });

  /*
   * The verifier fails the card, the hub blocks it, and the leader sends it back to inProgress; the
   * worker's next run spends 300 on it. Bug caught (shipped): the leader counted as the card's worker
   * because it moved the card into inProgress, and the worker's turns after the send-back missing
   * from its worker tokens, Quality reading a different holder from the Tasks lens.
   */
  test('a leader sending a card back is not its worker, and the worker keeps its turns', async () => {
    const world = await newWorld();
    const coder = await h.newAgent(world.userId, { name: 'coder' });
    const lead = await h.newAgent(world.userId, { name: 'lead' });
    const reviewer = await h.newAgent(world.userId, { name: 'checker' });
    const worker = await newSession(world, coder);
    const leader = await newSession(world, lead);
    const start = ago(10 * HOUR);
    const review = after(start, 20 * MINUTE);
    const task = await reviewedCard(world, {
      worker,
      reviewer,
      start,
      tokens: 100,
      rounds: [{ verdict: 'fail', findings: ['No test'], at: review }],
      status: 'inProgress',
      failed: 1,
    });
    const sentBack = after(review, HOUR);
    await move(world, task, 'blocked', {
      by: 'hub',
      at: after(review, 30 * MINUTE),
      from: 'needsReview',
    });
    await hubRun(world, leader, {
      startedAt: sentBack,
      endedAt: after(sentBack, MINUTE),
      outcome: 'finished',
    });
    await move(world, task, 'inProgress', { by: leader, at: sentBack, from: 'blocked' });
    await spend(world, leader, after(sentBack, MINUTE), 50);
    await hubRun(world, worker, {
      startedAt: after(sentBack, 5 * MINUTE),
      endedAt: after(sentBack, 10 * MINUTE),
      outcome: 'finished',
    });
    await spend(world, worker, after(sentBack, 10 * MINUTE), 300);
    const answer = await quality(world);
    expect(answer.workers.map((row) => [row.name, row.workerTokens.total])).toEqual([
      ['coder', 400],
    ]);
  });
});

describe('Waiting', () => {
  /*
   * Five blocks: ended by the owner's approval, by his rejection, by the lead, by the owner without
   * a decision (to cancelled), and two still open (one on the owner, one on the lead). Bug caught:
   * a block put on the owner because he moved the card or because the card is blocked now, an
   * open block cut short or left out, the waits not ordered longest first (newest first on a tie),
   * or the history missing.
   */
  test('whom a block waited on', async () => {
    const world = await newWorld();
    const coder = await h.newAgent(world.userId, { name: 'coder' });
    const worker = await newSession(world, coder);
    const blocked = async (
      title: string,
      at: Date,
      end: { by: string | null; to: TaskStatus; note: string | null; at: Date } | null,
      blockedBy?: 'patrick' | 'lead',
    ): Promise<number> => {
      const task = await newTask(world, title, {
        status: end === null ? 'blocked' : end.to,
        createdAt: ago(DAY),
        ...(blockedBy === undefined ? {} : { blockedBy }),
      });
      await move(world, task, 'inProgress', { by: worker, from: 'queued', at: ago(DAY) });
      await move(world, task, 'blocked', { by: worker, at, from: 'inProgress', note: title });
      if (end !== null) await move(world, task, end.to, { ...end, from: 'blocked' });
      return task;
    };
    const approved = await blocked('approved', ago(5 * HOUR), {
      by: null,
      to: 'inProgress',
      note: 'Approved',
      at: ago(3 * HOUR),
    });
    await blocked('rejected', ago(4 * HOUR), {
      by: null,
      to: 'inProgress',
      note: 'Rejected: not like that',
      at: ago(3 * HOUR),
    });
    await blocked('lead', ago(10 * HOUR), {
      by: 'hub',
      to: 'queued',
      note: null,
      at: ago(9 * HOUR),
    });
    await blocked('withdrawn', ago(12 * HOUR), {
      by: null,
      to: 'cancelled',
      note: null,
      at: ago(8 * HOUR),
    });
    await blocked('open on owner', ago(6 * HOUR), null, 'patrick');
    await blocked('open on lead', ago(HOUR), null, 'lead');
    const answer = await waiting(world);
    expect(answer.blocks.map((b) => [b.task.title, b.on, b.secs / 3600, b.open])).toEqual([
      ['open on owner', 'owner', 6, true],
      ['withdrawn', 'lead', 4, false],
      ['approved', 'owner', 2, false],
      ['open on lead', 'lead', 1, true],
      ['rejected', 'owner', 1, false],
      ['lead', 'lead', 1, false],
    ]);
    expect(answer.blocks[0]?.reason).toBe('open on owner');
    expect(answer.tiles.waitingNow.cards).toBe(1);
    expect(answer.tiles.waitingNow.longest?.task.title).toBe('open on owner');
    expect(answer.tiles.blockedOnOwnerSecs.value).toBe(9 * 3600);
    expect(answer.waitingOnOwner.map((wait) => [wait.task.title, wait.secs / 3600])).toEqual([
      ['open on owner', 6],
    ]);
    expect(
      answer.histories[String(approved)]?.map((e) => [e.fromStatus, e.toStatus, e.actorKind]),
    ).toEqual([
      ['queued', 'inProgress', 'agent'],
      ['inProgress', 'blocked', 'agent'],
      ['blocked', 'inProgress', 'owner'],
    ]);
  });

  /*
   * One card in progress across the range's start and done inside it, and one queued since a day
   * ago and still waiting. Bug caught: an interval counted whole rather than cut at the range's
   * start, an open interval not run to now, or the range before reading this range's part.
   */
  test('time in a status is cut to the range', async () => {
    const world = await newWorld();
    const coder = await h.newAgent(world.userId, { name: 'coder' });
    const worker = await newSession(world, coder);
    const crossing = await newTask(world, 'crossing', { status: 'done', createdAt: ago(9 * DAY) });
    await move(world, crossing, 'backlog', { by: null, at: ago(9 * DAY) });
    await move(world, crossing, 'queued', { by: null, from: 'backlog', at: ago(8 * DAY + HOUR) });
    await move(world, crossing, 'inProgress', { by: worker, from: 'queued', at: ago(8 * DAY) });
    await move(world, crossing, 'done', { by: worker, at: ago(6 * DAY) });
    const queued = await newTask(world, 'queued', { status: 'queued', createdAt: ago(DAY) });
    await move(world, queued, 'queued', { by: null, at: ago(DAY) });
    const answer = await waiting(world, 'week');
    const statuses = answer.workers[0]?.statuses;
    expect([statuses?.inProgress.total, statuses?.backlog.total]).toEqual([DAY / 1000, 0]);
    expect(answer.noWorker?.statuses.queued.total).toBe(DAY / 1000);
    expect(answer.workers[0]?.statuses.inProgress.perCard).toEqual({
      avg: DAY / 1000,
      median: DAY / 1000,
      p95: DAY / 1000,
    });
  });

  /*
   * A card created nine days ago and done six days ago, read on `week` (seven days), and one done
   * twice in the range. Bug caught: cycle time measured from the range's start or the card's first
   * move into the range, a card done twice counted twice in finished, or a done card outside the
   * last four weeks' edges counted in them.
   */
  test('cycle time of a card created before the range', async () => {
    const world = await newWorld();
    const old = await newTask(world, 'old', { status: 'done', createdAt: ago(9 * DAY) });
    await move(world, old, 'backlog', { by: null, at: ago(9 * DAY) });
    await move(world, old, 'done', { by: null, at: ago(6 * DAY), from: 'backlog' });
    const twice = await newTask(world, 'twice', { status: 'done', createdAt: ago(5 * DAY) });
    await move(world, twice, 'backlog', { by: null, at: ago(5 * DAY) });
    await move(world, twice, 'done', { by: null, at: ago(4 * DAY) });
    await move(world, twice, 'inProgress', { by: null, at: ago(3 * DAY) });
    await move(world, twice, 'done', { by: null, at: ago(2 * DAY) });
    const answer = await waiting(world, 'week');
    expect(answer.tiles.finished).toEqual({ value: 2, previous: 0 });
    expect(answer.tiles.cycleSecs.value).toBe((3 * DAY) / 1000);
    expect(answer.noWorker?.cycleSecs).toEqual({
      avg: (3 * DAY) / 1000,
      median: (3 * DAY) / 1000,
      p95: (3 * DAY) / 1000,
    });
    expect(answer.finishedPerWeek.map((week) => week.cards)).toEqual([0, 0, 0, 2]);
  });

  /*
   * A card through every status, created before the range and done inside it, with a block the
   * owner's approval ended and one the hub ended, and one card still open. Bug caught: a status left
   * out of the figures (so the parts fall short of the card's life), time after done counted, the
   * same stretch counted under two statuses, or an event dropped or merged with its neighbour, which
   * moves its stretch into the status before it (each status's total is asserted, so the stretch
   * shows up where it went); and a block put on the wrong party.
   */
  test("a card's status times add up to its life inside the range", async () => {
    const world = await newWorld();
    const coder = await h.newAgent(world.userId, { name: 'coder' });
    const worker = await newSession(world, coder);
    const steps: Array<[TaskStatus, number, string | null]> = [
      ['backlog', 10, null],
      ['queued', 8, null],
      ['inProgress', 6.75, worker],
      ['blocked', 6, worker],
      ['inProgress', 5, null],
      ['needsReview', 4, worker],
      ['inReview', 3.5, 'hub'],
      ['parked', 3, null],
      ['backlog', 2.5, null],
      ['blocked', 2, worker],
      ['queued', 1.5, 'hub'],
      ['done', 1, null],
    ];
    const card = await newTask(world, 'through', { status: 'done', createdAt: ago(10 * DAY) });
    let from: TaskStatus | null = null;
    for (const [to, days, by] of steps) {
      await move(world, card, to, { by, at: ago(days * DAY), from, note: 'Approved' });
      from = to;
    }
    const open = await newTask(world, 'open', { status: 'queued', createdAt: ago(3 * DAY) });
    await move(world, open, 'queued', { by: null, at: ago(3 * DAY) });
    const answer = await waiting(world, 'week');
    const totals = (figures: { statuses: Record<string, { total: number }> } | null | undefined) =>
      Object.fromEntries(
        Object.entries(figures?.statuses ?? {}).map(([status, time]) => [
          status,
          time.total / (DAY / 1000),
        ]),
      );
    // the week starts 7 days ago: queued from 7 to 6.75 and 1.5 to 1, in progress 6.75 to 6 and 5 to
    // 4, and the rest one stretch each; 6 days in all
    expect(totals(answer.workers[0])).toEqual({
      queued: 0.75,
      inProgress: 1.75,
      needsReview: 0.5,
      inReview: 0.5,
      blockedOwner: 1,
      blockedLead: 0.5,
      backlog: 0.5,
      parked: 0.5,
    });
    expect(totals(answer.noWorker)).toEqual({
      queued: 3,
      inProgress: 0,
      needsReview: 0,
      inReview: 0,
      blockedOwner: 0,
      blockedLead: 0,
      backlog: 0,
      parked: 0,
    });
  });
});

/*
 * Another user's cards, card moves, blocks with reasons, verifications with findings, runs, sessions
 * and usage, in the same hours as the caller's own card. Bug caught: a query of Quality or Waiting
 * joining a table without the caller's user, so another user's cards, card titles, block reasons,
 * findings or worker tokens join the caller's (a stranger with no data, as the endpoint tests seed,
 * proves only the 404).
 */
test("another user's data reaches neither Quality nor Waiting", async () => {
  const world = await newWorld();
  const coder = await h.newAgent(world.userId, { name: 'coder' });
  const reviewer = await h.newAgent(world.userId, { name: 'checker' });
  await reviewedCard(world, {
    worker: await newSession(world, coder),
    reviewer,
    start: ago(4 * HOUR),
    tokens: 100,
    rounds: [{ verdict: 'fail', findings: ['Mine'], at: ago(3 * HOUR) }],
    status: 'blocked',
    blockedBy: 'patrick',
    failed: 1,
  });
  const read = async () => ({ quality: await quality(world), waiting: await waiting(world) });
  const alone = await read();
  const stranger = await seedStranger(h, ago(4 * HOUR));
  const withStranger = await read();
  expect(withStranger).toEqual(alone);
  // the stranger's own tabs show what was seeded, so the comparison above has something to miss
  const own = { quality: await quality(stranger), waiting: await waiting(stranger) };
  expect([own.quality.workers[0]?.tasks, own.waiting.blocks.length]).toEqual([2, 3]);
  expect(JSON.stringify(withStranger)).not.toContain(STRANGER);
});

describe('the endpoints', () => {
  const path = (tab: string, query: Record<string, string>): string =>
    `/api/v1/usage/tabs/${tab}?${new URLSearchParams({ range: 'all', tz: 'UTC', ...query }).toString()}`;

  /*
   * Medium tier, one per tab. Bug caught: the route not reached or not counting the caller's
   * default account when the read names none, a bad range answered with anything but a 400 on its
   * field, or another user's account readable (and told apart from a missing one).
   */
  for (const tab of ['quality', 'waiting'] as const) {
    test(`${tab}: the default account, a bad range and another user's account`, async () => {
      const mine = await newWorld();
      const stranger = await newWorld();
      const reviewer = await h.newAgent(mine.userId, { name: 'checker' });
      const now = Date.now();
      const task = await newTask(mine, 'card', { status: 'done', createdAt: new Date(now - HOUR) });
      await move(mine, task, 'inProgress', { by: null, at: new Date(now - HOUR) });
      await move(mine, task, 'done', { by: null, at: new Date(now - MINUTE) });
      const session = await newSession(mine, reviewer);
      await verify(mine, task, session, {
        agent: reviewer,
        round: 1,
        verdict: 'pass',
        at: new Date(now - 30 * MINUTE),
      });
      const ok = await h.api(mine.userId, 'GET', path(tab, {}));
      expect(ok.status).toBe(200);
      expect(tab === 'quality' ? ok.json.tiles.done.value : ok.json.tiles.finished.value).toBe(1);
      const refused = await h.api(mine.userId, 'GET', path(tab, { range: 'year' }));
      expect([refused.status, refused.json.issues?.[0]?.path]).toEqual([400, 'range']);
      const foreign = await h.api(
        mine.userId,
        'GET',
        path(tab, { accountId: String(stranger.accountId) }),
      );
      const [maxId] = await sql(`SELECT max("id") AS "id" FROM "accounts"`, []);
      const absent = await h.api(
        mine.userId,
        'GET',
        path(tab, { accountId: String(Number(maxId?.['id']) + 1000) }),
      );
      expect([foreign.status, absent.status]).toEqual([404, 404]);
      expect(foreign.json).toEqual(absent.json);
    });
  }
});
