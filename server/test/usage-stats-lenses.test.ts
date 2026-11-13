import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import type { TaskStatus } from '../../shared/validation/Board';
import type { UsageRangeName } from '../../shared/validation/UsageStats';
import {
  hubRun,
  move,
  newPlan,
  newSession,
  newTask,
  planned,
  run,
  runOf,
  spend,
  sql,
  verify,
  newWorld as worldOf,
} from './usageWorld';
import type { Spend, World } from './usageWorld';

/*
 * The Chats, Tasks and Plans lenses of the Usage page and their details (modules/usageStats,
 * shared/validation/UsageStats.ts) against a scratch database: where each usage row lands (a chat's
 * tree, a worker's in-progress intervals, a verifier's card, a plan's cards and planning tree), and
 * that every lens adds up to the Tokens tile, through the modules at a fixed time; then the endpoints
 * through the real HTTP layer at the real time, with the cross-user checks.
 *
 * High tier: these are the sums the page shows as each chat's, card's and plan's share of the
 * weekly limit, and a row counted twice or nowhere reads as a true number.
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

const NOW = new Date('2026-11-11T16:00:00.000Z');
const at = (iso: string): Date => new Date(iso);
const before = (date: Date, ms: number): Date => new Date(date.getTime() - ms);

const newWorld = async (): Promise<World> => worldOf(h);

const bounds = async (world: World, range: UsageRangeName, tz = 'UTC') => {
  const { resolveRange } = await import('../modules/usageStats/range');
  return resolveRange(world.accountId, range, tz, NOW);
};

const chats = async (world: World, range: UsageRangeName = 'all', tz = 'UTC') => {
  const { chatUsageRows } = await import('../modules/usageStats/chats');
  return chatUsageRows(world.userId, await bounds(world, range, tz));
};

const chatDetail = async (world: World, sessionId: string, range: UsageRangeName = 'all') => {
  const { chatUsageDetail } = await import('../modules/usageStats/chats');
  return chatUsageDetail(world.userId, sessionId, await bounds(world, range));
};

const tasks = async (world: World) => {
  const { taskUsageRows } = await import('../modules/usageStats/tasks');
  return taskUsageRows(world.userId, await bounds(world, 'all'));
};

const taskDetail = async (world: World, taskId: number) => {
  const { taskUsageDetail } = await import('../modules/usageStats/tasks');
  return taskUsageDetail(world.userId, taskId, await bounds(world, 'all'));
};

const plans = async (world: World) => {
  const { planUsageRows } = await import('../modules/usageStats/plans');
  return planUsageRows(world.userId, await bounds(world, 'all'));
};

const planDetail = async (world: World, planId: number) => {
  const { planUsageDetail } = await import('../modules/usageStats/plans');
  return planUsageDetail(world.userId, planId, await bounds(world, 'all'));
};

// A usage row of `tokens` tokens that took 1.5 ms a token (so its seconds differ from its tokens,
// and from its durationApiMs, which usageWorld sets to half the duration plus one).
const timed = (tokens: number): Spend => ({ input: tokens, ms: tokens * 1500 });

const tokensByKey = (rows: Array<{ key: string; tokens: number }>): Record<string, number> =>
  Object.fromEntries(rows.map((row) => [row.key, row.tokens]));

describe('the worker split', () => {
  /*
   * One session works card A from 10:00 to 11:00, then card B from 11:30 on; one usage row of it at
   * each time below. Bug caught, one per case: a row before the first move counted for a card; the
   * move's own instant left out (or the next event's instant counted in); a row between two cards
   * given to the one before; a card still in progress closed at its start.
   */
  const cases: Array<{ name: string; when: string; card: 'A' | 'B' | null }> = [
    { name: 'before the first move, outside any task', when: '09:00', card: null },
    { name: 'at the move into inProgress, the card moved', when: '10:00', card: 'A' },
    { name: 'inside the interval', when: '10:30', card: 'A' },
    { name: 'at the card leaving inProgress, outside', when: '11:00', card: null },
    { name: 'between two cards, outside', when: '11:15', card: null },
    { name: 'at the second card taken, the second card', when: '11:30', card: 'B' },
    { name: 'while the second card is still in progress', when: '15:00', card: 'B' },
  ];
  for (const c of cases) {
    test(c.name, async () => {
      const world = await newWorld();
      const worker = await newSession(world, await h.newAgent(world.userId, { name: 'coder' }));
      const a = await newTask(world, 'A', { status: 'needsReview' });
      const b = await newTask(world, 'B', { status: 'inProgress' });
      await move(world, a, 'inProgress', {
        by: worker,
        from: 'queued',
        at: at('2026-11-11T10:00:00.000Z'),
      });
      await move(world, a, 'needsReview', { by: worker, at: at('2026-11-11T11:00:00.000Z') });
      await move(world, b, 'inProgress', {
        by: worker,
        from: 'queued',
        at: at('2026-11-11T11:30:00.000Z'),
      });
      await spend(world, worker, at(`2026-11-11T${c.when}:00.000Z`), 7);
      const answer = await tasks(world);
      const ids = { A: String(a), B: String(b) };
      expect(tokensByKey(answer.rows)).toEqual(c.card === null ? {} : { [ids[c.card]]: 7 });
      expect(answer.outside.tokens).toBe(c.card === null ? 7 : 0);
      expect(answer.total.tokens).toBe(7);
    });
  }
});

describe('a turn that moves its own card', () => {
  /*
   * A usage row is written when its turn's result arrives, after the turn ended, so a worker that
   * moves its card out of inProgress inside its turn writes the turn's row after the move. Cards
   * A and B, worked by one session; `runs` are its runs, `moves` its moves and `rows` its usage rows
   * (all minutes past 10:00), with the card each row belongs to. Bug caught, one per case: the turn
   * that sent its card to review counted outside any task (shipped: the row lies past the card's
   * interval); the same with its run still open; a row of no run given to a card it lies outside; a
   * later run after the card left counted for it; two cards held at once given to the one taken
   * first, or a run moving two cards splitting its rows by the wrong one; a card taken again losing
   * to one held since before.
   */
  const cases: Array<{
    name: string;
    runs: Array<[number, number | null]>;
    moves: Array<['A' | 'B', TaskStatus, number]>;
    rows: Array<[number, 'A' | 'B' | null]>;
  }> = [
    {
      name: 'its turn ends after it sent the card to review',
      runs: [[0, 21]],
      moves: [
        ['A', 'inProgress', 1],
        ['A', 'needsReview', 20],
      ],
      rows: [[21, 'A']],
    },
    {
      name: 'its run is still open',
      runs: [[0, null]],
      moves: [
        ['A', 'inProgress', 1],
        ['A', 'needsReview', 20],
      ],
      rows: [[21, 'A']],
    },
    {
      name: 'a row of no run keeps the instant rule',
      runs: [[-60, -30]],
      moves: [
        ['A', 'inProgress', 1],
        ['A', 'needsReview', 20],
      ],
      rows: [
        [10, 'A'],
        [21, null],
      ],
    },
    {
      name: 'a later run after the card left is outside',
      runs: [
        [0, 21],
        [60, 65],
      ],
      moves: [
        ['A', 'inProgress', 1],
        ['A', 'needsReview', 20],
      ],
      rows: [
        [21, 'A'],
        [65, null],
      ],
    },
    {
      name: 'two cards held at once go to the one taken last',
      runs: [[0, 40]],
      moves: [
        ['A', 'inProgress', 1],
        ['B', 'inProgress', 10],
        ['B', 'needsReview', 30],
      ],
      rows: [
        [5, 'A'],
        [40, 'B'],
      ],
    },
    {
      name: 'a card taken again wins over one held since before',
      runs: [],
      moves: [
        ['A', 'inProgress', 0],
        ['B', 'inProgress', 10],
        ['A', 'needsReview', 15],
        ['A', 'inProgress', 20],
      ],
      rows: [
        [12, 'B'],
        [17, 'B'],
        [25, 'A'],
      ],
    },
  ];
  const ten = at('2026-11-11T10:00:00.000Z');
  const past = (minutes: number): Date => new Date(ten.getTime() + minutes * MINUTE);
  for (const c of cases) {
    test(c.name, async () => {
      const world = await newWorld();
      const worker = await newSession(world, await h.newAgent(world.userId, { name: 'coder' }));
      const cards = { A: await newTask(world, 'A'), B: await newTask(world, 'B') };
      for (const [start, end] of c.runs) {
        await hubRun(world, worker, {
          startedAt: past(start),
          ...(end === null ? {} : { endedAt: past(end), outcome: 'finished' as const }),
        });
      }
      // each card starts queued, so the worker's first move of it is its accept
      const status: Record<'A' | 'B', TaskStatus> = { A: 'queued', B: 'queued' };
      for (const [card, to, minute] of c.moves) {
        await move(world, cards[card], to, { by: worker, from: status[card], at: past(minute) });
        status[card] = to;
      }
      const want: Record<string, number> = {};
      let outside = 0;
      for (const [index, [minute, card]] of c.rows.entries()) {
        const tokens = 10 ** index;
        await spend(world, worker, past(minute), tokens);
        if (card === null) outside += tokens;
        else want[cards[card]] = (want[cards[card]] ?? 0) + tokens;
      }
      const answer = await tasks(world);
      expect(tokensByKey(answer.rows)).toEqual(want);
      expect(answer.outside.tokens).toBe(outside);
    });
  }
});

describe('who holds the card', () => {
  /*
   * A card's worker in a working stretch is the agent whose session accepted it (queued to
   * inProgress); the card is in the hands of the session that took it (the accept, or its own
   * agent's unblock), whoever moves it back into inProgress after that, until it leaves the working
   * statuses or another worker takes it; a session's row counts for the card it held in inProgress
   * during the row's run. W and W2 are workers (two agents), L their leader; `runs` are each one's
   * runs, `moves` the card's history (card, from, to, by whom, minute past 10:00), `deleted` the
   * agents deleted after it, and `rows` each one's usage rows with the card each belongs to. Bug
   * caught, one per case (shipped: the first, second, third, fifth and sixth counted the worker's
   * later turns for no card, or the leader's for the card; the eighth and tenth gave the leader's
   * turns to the card): the owner's answer, the hub's time-box wake or a leader's send-back leaving
   * the worker's next turns outside any task, or giving the leader's own turns to the card; a
   * requeued card staying with its first worker; a worker holding two cards keeping the one taken
   * last when the other is handed back to it; a conductor's moves making it the worker of the cards
   * it moved; a run still open after a hand-back losing its rows; a leader opening a stretch from
   * backlog becoming its worker; a reassignment the hub never recorded crediting the new assignee
   * (it pins the limit: the agent that accepted keeps the card); a deleted agent's accept no longer
   * counting, so a leader's later send-back makes the leader the worker.
   */
  type Who = 'W' | 'W2' | 'L';
  const cases: Array<{
    name: string;
    runs: Array<[Who, number, number | null]>;
    moves: Array<['A' | 'B', TaskStatus, TaskStatus, Who | 'owner' | 'hub', number]>;
    deleted?: Array<Who>;
    rows: Array<[Who, number, 'A' | 'B' | null]>;
  }> = [
    {
      name: 'the owner answers a card its worker blocked on him',
      runs: [
        ['W', 0, 21],
        ['W', 60, 90],
      ],
      moves: [
        ['A', 'queued', 'inProgress', 'W', 1],
        ['A', 'inProgress', 'blocked', 'W', 20],
        ['A', 'blocked', 'inProgress', 'owner', 60],
      ],
      rows: [
        ['W', 21, 'A'],
        ['W', 90, 'A'],
      ],
    },
    {
      name: "the hub wakes the worker when the spike's time box runs out",
      runs: [
        ['W', 0, 30],
        ['W', 45, 60],
      ],
      moves: [
        ['A', 'queued', 'inProgress', 'W', 1],
        ['A', 'inProgress', 'inProgress', 'hub', 45],
      ],
      rows: [
        ['W', 30, 'A'],
        ['W', 60, 'A'],
      ],
    },
    {
      name: 'a leader sends a failed card back to its worker',
      runs: [
        ['W', 0, 21],
        ['L', 45, 50],
        ['W', 55, 80],
      ],
      moves: [
        ['A', 'queued', 'inProgress', 'W', 1],
        ['A', 'inProgress', 'needsReview', 'W', 20],
        ['A', 'needsReview', 'blocked', 'hub', 40],
        ['A', 'blocked', 'inProgress', 'L', 48],
      ],
      rows: [
        ['W', 21, 'A'],
        ['L', 50, null],
        ['W', 80, 'A'],
      ],
    },
    {
      name: 'a card requeued and taken by another worker is theirs',
      runs: [
        ['W', 0, 21],
        ['L', 29, 31],
        ['W2', 40, 70],
        ['W', 50, 55],
      ],
      moves: [
        ['A', 'queued', 'inProgress', 'W', 1],
        ['A', 'inProgress', 'blocked', 'W', 20],
        ['A', 'blocked', 'queued', 'L', 30],
        ['A', 'queued', 'inProgress', 'W2', 40],
      ],
      rows: [
        ['W', 21, 'A'],
        ['L', 31, null],
        ['W', 55, null],
        ['W2', 70, 'A'],
      ],
    },
    {
      name: 'a worker holding two cards works the one handed back last',
      runs: [
        ['W', 0, 20],
        ['W', 60, 90],
      ],
      moves: [
        ['A', 'queued', 'inProgress', 'W', 1],
        ['A', 'inProgress', 'blocked', 'W', 10],
        ['B', 'queued', 'inProgress', 'W', 15],
        ['A', 'blocked', 'inProgress', 'owner', 60],
      ],
      rows: [
        ['W', 20, 'B'],
        ['W', 90, 'A'],
      ],
    },
    {
      name: 'a conductor that moves many cards works none of them',
      runs: [
        ['W', 0, 12],
        ['W2', 0, 12],
        ['L', 25, 40],
        ['W', 30, 50],
        ['W2', 35, 55],
      ],
      moves: [
        ['A', 'queued', 'inProgress', 'W', 1],
        ['B', 'queued', 'inProgress', 'W2', 2],
        ['A', 'inProgress', 'needsReview', 'W', 10],
        ['B', 'inProgress', 'blocked', 'W2', 11],
        ['A', 'needsReview', 'inProgress', 'L', 30],
        ['B', 'blocked', 'inProgress', 'L', 35],
      ],
      rows: [
        ['W', 12, 'A'],
        ['W2', 12, 'B'],
        ['L', 40, null],
        ['W', 50, 'A'],
        ['W2', 55, 'B'],
      ],
    },
    {
      name: 'a run still open after the card is handed back',
      runs: [
        ['W', 0, 21],
        ['W', 60, null],
      ],
      moves: [
        ['A', 'queued', 'inProgress', 'W', 1],
        ['A', 'inProgress', 'blocked', 'W', 20],
        ['A', 'blocked', 'inProgress', 'owner', 60],
      ],
      rows: [['W', 75, 'A']],
    },
    {
      name: 'a leader moving a card from backlog into work is not its worker, nor is anyone',
      runs: [
        ['L', 0, 5],
        ['W', 10, 40],
        ['W', 60, 80],
      ],
      moves: [
        ['A', 'backlog', 'inProgress', 'L', 2],
        ['A', 'inProgress', 'needsReview', 'W', 30],
        ['A', 'needsReview', 'queued', 'L', 50],
        ['A', 'queued', 'inProgress', 'W', 60],
      ],
      rows: [
        ['L', 5, null],
        ['W', 40, null],
        ['W', 80, 'A'],
      ],
    },
    {
      name: 'a card reassigned while in work stays with the agent that accepted it',
      runs: [
        ['W', 0, 21],
        ['L', 45, 48],
        ['W2', 50, 70],
      ],
      // between minutes 20 and 46 the lead reassigns the card from W to W2: no event is written
      moves: [
        ['A', 'queued', 'inProgress', 'W', 1],
        ['A', 'inProgress', 'blocked', 'W', 20],
        ['A', 'blocked', 'inProgress', 'L', 46],
        ['A', 'inProgress', 'needsReview', 'W2', 65],
      ],
      rows: [
        ['W', 21, 'A'],
        ['L', 48, null],
        ['W2', 70, null],
      ],
    },
    {
      name: 'an accept by an agent deleted since still names the worker',
      runs: [
        ['W', 0, 21],
        ['L', 45, 50],
        ['W', 55, 80],
      ],
      moves: [
        ['A', 'queued', 'inProgress', 'W', 1],
        ['A', 'inProgress', 'needsReview', 'W', 20],
        ['A', 'needsReview', 'inProgress', 'L', 48],
      ],
      deleted: ['W'],
      rows: [
        ['W', 21, 'A'],
        ['L', 50, null],
        ['W', 80, 'A'],
      ],
    },
  ];
  const ten = at('2026-11-11T10:00:00.000Z');
  const past = (minutes: number): Date => new Date(ten.getTime() + minutes * MINUTE);
  for (const c of cases) {
    test(c.name, async () => {
      const world = await newWorld();
      const agents: Record<Who, number> = {
        W: await h.newAgent(world.userId, { name: 'coder' }),
        W2: await h.newAgent(world.userId, { name: 'tester' }),
        L: await h.newAgent(world.userId, { name: 'lead' }),
      };
      const who: Record<Who, string> = {
        W: await newSession(world, agents.W),
        W2: await newSession(world, agents.W2),
        L: await newSession(world, agents.L),
      };
      const cards = { A: await newTask(world, 'A'), B: await newTask(world, 'B') };
      for (const [session, start, end] of c.runs) {
        await hubRun(world, who[session], {
          startedAt: past(start),
          ...(end === null ? {} : { endedAt: past(end), outcome: 'finished' as const }),
        });
      }
      for (const [card, from, to, by, minute] of c.moves) {
        const actor = by === 'owner' ? null : by === 'hub' ? 'hub' : who[by];
        await move(world, cards[card], to, { by: actor, from, at: past(minute) });
      }
      // deleting an agent nulls actorAgentId on its events and agentId on its sessions
      for (const gone of c.deleted ?? []) {
        await sql(`DELETE FROM "agents" WHERE "id" = $1`, [agents[gone]]);
      }
      const want: Record<string, number> = {};
      let outside = 0;
      for (const [index, [session, minute, card]] of c.rows.entries()) {
        const tokens = 10 ** index;
        await spend(world, who[session], past(minute), tokens);
        if (card === null) outside += tokens;
        else want[cards[card]] = (want[cards[card]] ?? 0) + tokens;
      }
      const answer = await tasks(world);
      expect(tokensByKey(answer.rows)).toEqual(want);
      expect(answer.outside.tokens).toBe(outside);
    });
  }
});

describe("a chat's tree", () => {
  interface Tree {
    world: World;
    root: string;
    child: string;
    grandchild: string;
  }

  // A conductor's chat, a sub-agent it dispatched, and one that sub-agent dispatched.
  const tree = async (): Promise<Tree> => {
    const world = await newWorld();
    const agent = await h.newAgent(world.userId, { name: 'conductor' });
    const root = await newSession(world, agent, {
      title: 'Ship it',
      createdAt: before(NOW, 3 * HOUR),
    });
    const child = await newSession(world, agent, {
      parent: root,
      createdAt: before(NOW, 2 * HOUR),
    });
    const grandchild = await newSession(world, agent, {
      parent: child,
      createdAt: before(NOW, HOUR),
    });
    return { world, root, child, grandchild };
  };

  /*
   * Range `week` with no weekly report: the last 7 days. Bug caught, one per case: a grandchild's
   * usage left out of the chat (only direct children summed); usage before the range counted, or
   * its session counted as a sub-agent; a sub-agent that spent nothing hiding the one below it, or
   * the one below drawn at a depth whose parent the tree does not show; the root counted out of the
   * sub-agents when it did not run in the range.
   */
  const cases: Array<{
    name: string;
    spend: (t: Tree) => Promise<void>;
    row: { tokens: number; secs: number; runs: number; subAgents: number };
    lines: (t: Tree) => Array<{ sessionId: string; depth: number; tokens: number; secs: number }>;
  }> = [
    {
      name: 'three levels deep roll up into the chat',
      spend: async (t) => {
        await spend(t.world, t.root, before(NOW, HOUR), timed(1));
        await spend(t.world, t.child, before(NOW, HOUR), timed(10));
        await spend(t.world, t.grandchild, before(NOW, HOUR), timed(100));
      },
      row: { tokens: 111, secs: 166.5, runs: 3, subAgents: 2 },
      lines: (t) => [
        { sessionId: t.root, depth: 0, tokens: 1, secs: 1.5 },
        { sessionId: t.child, depth: 1, tokens: 10, secs: 15 },
        { sessionId: t.grandchild, depth: 2, tokens: 100, secs: 150 },
      ],
    },
    {
      name: 'a descendant that ran before the range is left out',
      spend: async (t) => {
        await spend(t.world, t.root, before(NOW, HOUR), timed(1));
        await spend(t.world, t.child, before(NOW, HOUR), timed(10));
        await spend(t.world, t.grandchild, before(NOW, 8 * DAY), timed(100));
      },
      row: { tokens: 11, secs: 16.5, runs: 2, subAgents: 1 },
      lines: (t) => [
        { sessionId: t.root, depth: 0, tokens: 1, secs: 1.5 },
        { sessionId: t.child, depth: 1, tokens: 10, secs: 15 },
      ],
    },
    {
      name: 'a sub-agent with no usage still carries the one below it',
      spend: async (t) => {
        await spend(t.world, t.root, before(NOW, HOUR), timed(1));
        await spend(t.world, t.grandchild, before(NOW, HOUR), timed(100));
      },
      row: { tokens: 101, secs: 151.5, runs: 2, subAgents: 1 },
      lines: (t) => [
        { sessionId: t.root, depth: 0, tokens: 1, secs: 1.5 },
        { sessionId: t.grandchild, depth: 1, tokens: 100, secs: 150 },
      ],
    },
    {
      name: 'a chat whose root spent nothing in the range counts every run as a sub-agent',
      spend: async (t) => {
        await spend(t.world, t.child, before(NOW, HOUR), timed(10));
        await spend(t.world, t.grandchild, before(NOW, HOUR), timed(100));
      },
      row: { tokens: 110, secs: 165, runs: 2, subAgents: 2 },
      lines: (t) => [
        { sessionId: t.child, depth: 1, tokens: 10, secs: 15 },
        { sessionId: t.grandchild, depth: 2, tokens: 100, secs: 150 },
      ],
    },
  ];
  for (const c of cases) {
    test(c.name, async () => {
      const t = await tree();
      await c.spend(t);
      const answer = await chats(t.world, 'week');
      expect(answer.rows).toMatchObject([{ key: t.root, name: 'Ship it', ...c.row }]);
      const detail = await chatDetail(t.world, t.root, 'week');
      expect(
        detail.lines.map(({ sessionId, depth, tokens, secs }) => ({
          sessionId,
          depth,
          tokens,
          secs,
        })),
      ).toEqual(c.lines(t));
    });
  }

  // Bug caught: a verifier session (parentless, the hub's) listed as a chat, or its usage dropped
  // from the lens so the column no longer adds up; its detail served as a chat's.
  test('a verifier is no chat, and its usage is outside any chat', async () => {
    const t = await tree();
    await spend(t.world, t.root, before(NOW, HOUR), 1);
    const reviewer = await h.newAgent(t.world.userId, { name: 'ux' });
    const verifier = await run(t.world, reviewer, before(NOW, HOUR), 50);
    await verify(t.world, await newTask(t.world, 'Card'), verifier, {
      agent: reviewer,
      round: 1,
      verdict: 'pass',
    });
    const answer = await chats(t.world);
    expect(answer.rows.map((row) => row.key)).toEqual([t.root]);
    expect(answer.outside.tokens).toBe(50);
    expect(answer.total.tokens).toBe(51);
    await expect(chatDetail(t.world, verifier)).rejects.toMatchObject({ kind: 'notFound' });
    await expect(chatDetail(t.world, t.child)).rejects.toMatchObject({ kind: 'notFound' });
  });

  /*
   * Bug caught, one per case: a chat shown running only when its root runs (a sub-agent working is
   * missed); stopped read from any run but the root's newest; a chat with nothing open not idle.
   */
  const statuses: Array<{
    name: string;
    runs: (t: Tree) => Promise<void>;
    status: 'running' | 'stopped' | 'idle';
  }> = [
    {
      name: 'running while a sub-agent has a run open',
      runs: async (t) => {
        await runOf(t.world, t.root, 'stopped');
        await runOf(t.world, t.grandchild, null);
      },
      status: 'running',
    },
    {
      name: "stopped when the root's newest run was stopped",
      runs: async (t) => {
        await runOf(t.world, t.root, 'finished');
        await runOf(t.world, t.root, 'stopped');
      },
      status: 'stopped',
    },
    {
      name: "idle when the root's newest run finished",
      runs: async (t) => {
        await runOf(t.world, t.root, 'stopped');
        await runOf(t.world, t.root, 'finished');
      },
      status: 'idle',
    },
  ];
  for (const c of statuses) {
    test(c.name, async () => {
      const t = await tree();
      await spend(t.world, t.root, before(NOW, HOUR), 1);
      await c.runs(t);
      expect((await chats(t.world)).rows[0]?.status).toBe(c.status);
    });
  }

  /*
   * Bug caught, one per case: an untitled chat named with nothing; its day taken in UTC instead of
   * the caller's zone (23:30 UTC is the next day in Berlin); a chat of no agent naming one.
   */
  const names: Array<{ name: string; agent: boolean; tz: string; expected: string }> = [
    {
      name: 'from its agent and its day in the zone',
      agent: true,
      tz: 'Europe/Berlin',
      expected: 'Chat with coder, 11 Nov',
    },
    { name: 'with no agent', agent: false, tz: 'UTC', expected: 'Chat, 10 Nov' },
  ];
  for (const c of names) {
    test(`an untitled chat is named ${c.name}`, async () => {
      const world = await newWorld();
      const agent = c.agent ? await h.newAgent(world.userId, { name: 'coder' }) : null;
      const root = await newSession(world, agent, { createdAt: at('2026-11-10T23:30:00.000Z') });
      await spend(world, root, before(NOW, HOUR), 3);
      expect((await chats(world, 'all', c.tz)).rows[0]?.name).toBe(c.expected);
    });
  }
});

// Bug caught: rounds counted per verification instead of per round, findings taken from a
// verification still running, the worker named from an older session, or the rounds not grouped
// in order with each verifier's own findings.
test('a card with several verifier rounds lists its worker and each round', async () => {
  const world = await newWorld();
  const coder = await h.newAgent(world.userId, { name: 'coder' });
  const ux = await h.newAgent(world.userId, { name: 'ux' });
  const tests = await h.newAgent(world.userId, { name: 'tests' });
  const task = await newTask(world, 'Inbox', { status: 'inReview' });
  const first = await newSession(world, await h.newAgent(world.userId, { name: 'drafter' }));
  const worker = await newSession(world, coder);
  await move(world, task, 'inProgress', { by: first, at: before(NOW, 6 * HOUR), from: 'queued' });
  await move(world, task, 'queued', { by: null, at: before(NOW, 5.5 * HOUR), from: 'inProgress' });
  await move(world, task, 'inProgress', { by: worker, at: before(NOW, 5 * HOUR), from: 'queued' });
  await spend(world, worker, before(NOW, 4 * HOUR), { input: 1000, ms: 2500 });
  const verifiers: Array<[number, number, 'pass' | 'fail' | null, Array<string>, number]> = [
    [1, ux, 'fail', ['No empty state', 'Vague label'], 10],
    [1, tests, 'pass', [], 20],
    [2, ux, null, ['Not yet decided'], 30],
  ];
  const sessions: Array<string> = [];
  for (const [round, agent, verdict, findings, tokens] of verifiers) {
    const sessionId = await run(world, agent, before(NOW, HOUR), {
      input: tokens,
      ms: tokens * 100,
    });
    await verify(world, task, sessionId, { agent, round, verdict, findings });
    sessions.push(sessionId);
  }
  const answer = await tasks(world);
  expect(answer.rows).toMatchObject([
    {
      key: String(task),
      name: 'Inbox',
      tokens: 1060,
      secs: 8.5,
      runs: 4,
      rounds: 2,
      findings: 2,
    },
  ]);
  expect(answer.rows[0]).toMatchObject({ worker: 'coder', status: 'inReview', plan: null });
  const detail = await taskDetail(world, task);
  expect(
    detail.workers.map(({ sessionId, tokens, secs }) => ({ sessionId, tokens, secs })),
  ).toEqual([
    { sessionId: first, tokens: 0, secs: 0 },
    { sessionId: worker, tokens: 1000, secs: 2.5 },
  ]);
  expect(detail.rounds).toMatchObject([
    {
      round: 1,
      runs: [
        {
          sessionId: sessions[0],
          agentName: 'ux',
          verdict: 'fail',
          findings: ['No empty state', 'Vague label'],
          tokens: 10,
          secs: 1,
        },
        {
          sessionId: sessions[1],
          agentName: 'tests',
          verdict: 'pass',
          findings: [],
          tokens: 20,
          secs: 2,
        },
      ],
    },
    { round: 2, runs: [{ sessionId: sessions[2], verdict: null, tokens: 30, secs: 3 }] },
  ]);
});

// Bug caught: a planning chat's sub-agents left out of its plan; a card of the plan not counted, or
// a card of no plan counted in it; tokens by agent not grouped or not most first; the detail's two
// lists not adding up to the row.
test("a plan holds its planning chat's tree and its cards", async () => {
  const world = await newWorld();
  const planner = await h.newAgent(world.userId, { name: 'planner' });
  const coder = await h.newAgent(world.userId, { name: 'coder' });
  const plan = await newPlan(h, world, 'Inbox');
  const chat = await newSession(world, planner, { title: 'Plan the inbox' });
  const recon = await newSession(world, null, { parent: chat });
  await planned(world, plan, chat, 'rapid');
  await spend(world, chat, before(NOW, 3 * HOUR), { input: 100, ms: 2000 });
  await spend(world, recon, before(NOW, 3 * HOUR), { input: 50, ms: 500 });
  const ofPlan = await newTask(world, 'List', { planId: plan, status: 'done' });
  const ofNone = await newTask(world, 'Loose');
  for (const [task, tokens, ms] of [
    [ofPlan, 400, 1500],
    [ofNone, 9, 3000],
  ] as const) {
    const worker = await newSession(world, coder);
    await move(world, task, 'inProgress', {
      by: worker,
      from: 'queued',
      at: before(NOW, 2 * HOUR),
    });
    await spend(world, worker, before(NOW, HOUR), { input: tokens, ms });
  }
  const answer = await plans(world);
  expect(answer.rows).toEqual([
    {
      key: String(plan),
      name: 'Inbox',
      runs: 3,
      tokens: 550,
      secs: 4,
      costMicros: 0,
      // its three runs: 50, 100 and 400 tokens; 0.5, 1.5 and 2 s (nearest rank)
      spread: {
        tokens: { avg: 550 / 3, median: 100, p95: 400 },
        secs: { avg: 4 / 3, median: 1.5, p95: 2 },
      },
      tasks: 1,
      byAgent: [
        { name: 'coder', tokens: 400 },
        { name: 'planner', tokens: 100 },
        { name: null, tokens: 50 },
      ],
      status: 'backlog',
    },
  ]);
  expect(answer.outside).toMatchObject({ tokens: 9, secs: 3 });
  const detail = await planDetail(world, plan);
  expect(detail.chats).toEqual([
    { sessionId: chat, name: 'Plan the inbox', sequence: 'rapid', tokens: 150, secs: 2.5 },
  ]);
  expect(detail.tasks).toMatchObject([
    { id: ofPlan, title: 'List', tokens: 400, secs: 1.5, status: 'done' },
  ]);
  expect((await chats(world)).rows.find((row) => row.key === chat)).toMatchObject({
    sequence: 'rapid',
    tokens: 150,
  });
});

/*
 * Bug caught: a usage row counted in two rows of a lens, or in none, so a column stops adding up to
 * the Tokens tile; with a worker split across two cards, a verifier, a plan with a planning chat, a
 * chat of no card and a session of no agent in one range.
 */
test('every lens adds up to the Tokens tile', async () => {
  const world = await newWorld();
  const coder = await h.newAgent(world.userId, { name: 'coder' });
  const ux = await h.newAgent(world.userId, { name: 'ux' });
  const plan = await newPlan(h, world, 'Board');
  const a = await newTask(world, 'A', { planId: plan });
  const b = await newTask(world, 'B');
  const conductor = await newSession(world, null, { title: 'Run the board' });
  const worker = await newSession(world, coder, { parent: conductor });
  await move(world, a, 'inProgress', { by: worker, from: 'queued', at: before(NOW, 5 * HOUR) });
  await move(world, b, 'inProgress', { by: worker, from: 'queued', at: before(NOW, 4 * HOUR) });
  await move(world, a, 'done', { by: null, at: before(NOW, 4 * HOUR) });
  for (const [when, tokens, cost] of [
    [6, 1, 3],
    [4.5, 20, 5],
    [3, 300, 7],
  ] as const) {
    await spend(world, worker, before(NOW, when * HOUR), { input: tokens, cost, ms: 1500 });
  }
  await spend(world, conductor, before(NOW, HOUR), 4000);
  const verifier = await run(world, ux, before(NOW, HOUR), 50_000);
  await verify(world, a, verifier, { agent: ux, round: 1, verdict: 'pass' });
  const planning = await run(world, coder, before(NOW, HOUR), 600_000);
  await planned(world, plan, planning, 'brainstorm');
  const { usageSummary } = await import('../modules/usageStats/summary');
  const tiles = (await usageSummary(world.userId, await bounds(world, 'all'), NOW)).tiles;
  const tile = { ...tiles.tokens, secs: tiles.secs.value };
  expect(tile.value).toBe(654_321);
  expect(tile.secs).toBe(4.5);
  const lenses = [await chats(world), await tasks(world), await plans(world)];
  for (const lens of lenses) {
    const column = lens.rows.reduce((sum, row) => sum + row.tokens, lens.outside.tokens);
    const cost = lens.rows.reduce((sum, row) => sum + row.costMicros, lens.outside.costMicros);
    expect({ lens: lens.lens, column, cost }).toEqual({
      lens: lens.lens,
      column: tile.value,
      cost: 15,
    });
    expect(lens.total.tokens).toBe(tile.value);
    const secs = lens.rows.reduce((sum, row) => sum + row.secs, lens.outside.secs);
    expect({ lens: lens.lens, secs }).toEqual({ lens: lens.lens, secs: tile.secs });
  }
  expect(tokensByKey(lenses[1]?.rows ?? [])).toEqual({ [a]: 50_020, [b]: 300 });
  expect(tokensByKey(lenses[2]?.rows ?? [])).toEqual({ [plan]: 650_020 });
});

/*
 * Medium tier, one test for the contract. Bug caught: a reviewer run that ended without a verdict
 * ('none': it could not start) counted as finished on the Spend tab and Trends, with its recorded
 * reason as a finding, so the same reviewer read 3 finished runs and 4 findings there and 2 and 3
 * on the Quality tab; and, the other way, that run's tokens or run count dropped with it, so a
 * lens stopped adding up to the Tokens tile.
 */
test('a reviewer run with no verdict is not finished, but its tokens and run still count', async () => {
  const world = await newWorld();
  const ux = await h.newAgent(world.userId, { name: 'ux' });
  const card = await newTask(world, 'Empty state');
  const runs: Array<[1 | 2 | 3, 'pass' | 'fail' | 'none', Array<string>, number]> = [
    [1, 'fail', ['No next step', 'Vague label', 'Low contrast'], 200],
    [2, 'none', ['The session could not start'], 400],
    [3, 'pass', [], 100],
  ];
  for (const [round, verdict, findings, tokens] of runs) {
    const sessionId = await run(world, ux, before(NOW, (4 - round) * HOUR), tokens);
    await verify(world, card, sessionId, { agent: ux, round, verdict, findings });
  }
  const { agentUsageRows } = await import('../modules/usageStats/agents');
  const { usageSummary } = await import('../modules/usageStats/summary');
  const { usageTrends } = await import('../modules/usageStats/trends');
  const range = await bounds(world, 'all');

  const [agent] = (await agentUsageRows(world.userId, range)).rows;
  expect(agent).toMatchObject({
    runs: 3,
    tokens: 700,
    reviewer: { finished: 2, findings: 3, perRun: 1.5, foundAny: 0.5 },
  });

  const { tiles } = await usageSummary(world.userId, range, NOW);
  expect({ tokens: tiles.tokens.value, runs: tiles.runs.value }).toEqual({ tokens: 700, runs: 3 });
  expect({ findings: tiles.findings.value, reviews: tiles.reviews.value }).toEqual({
    findings: 3,
    reviews: 2,
  });

  for (const [metric, total] of [
    ['findings', 3],
    ['runs', 3],
    ['tokens', 700],
  ] as const) {
    const answer = await usageTrends(world.userId, range, metric, 'agent');
    expect({ metric, total: answer.tiles.total.value }).toEqual({ metric, total });
  }

  const [task] = (await tasks(world)).rows;
  expect(task).toMatchObject({ findings: 3, tokens: 700 });
  for (const lens of [await tasks(world), await chats(world)]) {
    const column = lens.rows.reduce((sum, row) => sum + row.tokens, lens.outside.tokens);
    expect({ lens: lens.lens, column }).toEqual({ lens: lens.lens, column: tiles.tokens.value });
  }
});

describe('the endpoints', () => {
  const recent = (ago = 1): Date => new Date(Date.now() - ago * MINUTE);
  const path = (route: string, query: Record<string, string> = {}): string =>
    `/api/v1/usage/${route}?${new URLSearchParams({ range: 'week', tz: 'UTC', ...query }).toString()}`;

  interface Served {
    world: World;
    chat: string;
    task: number;
    plan: number;
  }

  // A planning chat whose session also works a card of its plan.
  const served = async (): Promise<Served> => {
    const world = await newWorld();
    const agent = await h.newAgent(world.userId, { name: 'planner' });
    const plan = await newPlan(h, world, 'Inbox');
    const chat = await newSession(world, agent, { title: 'Plan the inbox' });
    await planned(world, plan, chat, 'rapid');
    const task = await newTask(world, 'List', { planId: plan, status: 'inProgress' });
    await move(world, task, 'inProgress', { by: chat, from: 'queued', at: recent(3) });
    await spend(world, chat, recent(), 12);
    return { world, chat, task, plan };
  };

  // Medium tier. Bug caught: a lens of the three not routed (the 400 part 1 answered, or a 500).
  test('the rows answer the chats, tasks and plans lenses', async () => {
    const s = await served();
    for (const lens of ['chats', 'tasks', 'plans']) {
      const ok = await h.api(s.world.userId, 'GET', path('rows', { lens }));
      expect(ok.status).toBe(200);
      expect(ok.json).toMatchObject({ lens, total: { tokens: 12 }, rows: [{ tokens: 12 }] });
    }
  });

  // Medium tier. Bug caught: a detail not routed, or answering for an id it does not name.
  test('each detail answers for its chat, task and plan', async () => {
    const s = await served();
    const chat = await h.api(s.world.userId, 'GET', path(`chats/${s.chat}`));
    expect(chat.status).toBe(200);
    expect(chat.json).toMatchObject({ key: s.chat, lines: [{ sessionId: s.chat, depth: 0 }] });
    const task = await h.api(s.world.userId, 'GET', path(`tasks/${s.task}`));
    expect(task.status).toBe(200);
    expect(task.json).toMatchObject({ key: String(s.task), workers: [{ tokens: 12 }], rounds: [] });
    const plan = await h.api(s.world.userId, 'GET', path(`plans/${s.plan}`));
    expect(plan.status).toBe(200);
    // the planning chat is listed, its usage counted on the card it worked
    expect(plan.json).toMatchObject({
      key: String(s.plan),
      chats: [{ sessionId: s.chat, sequence: 'rapid', tokens: 0 }],
      tasks: [{ id: s.task, tokens: 12 }],
    });
  });

  // Authorization, one negative per resource type. Bug caught: another user's chat, card or plan
  // readable by id (or a malformed id a 500), or their usage in any of the caller's lenses.
  test("another user's chat, task and plan are not found, and their usage is in no lens", async () => {
    const [mine, theirs] = await Promise.all([served(), served()]);
    await spend(theirs.world, theirs.chat, recent(), 5000);
    for (const route of [
      `chats/${theirs.chat}`,
      `tasks/${theirs.task}`,
      `plans/${theirs.plan}`,
      'chats/not-a-uuid',
    ]) {
      expect({
        route,
        status: (await h.api(mine.world.userId, 'GET', path(route))).status,
      }).toEqual({
        route,
        status: 404,
      });
    }
    for (const lens of ['chats', 'tasks', 'plans']) {
      const listed = await h.api(mine.world.userId, 'GET', path('rows', { lens }));
      expect(listed.json.total.tokens).toBe(12);
      expect(listed.json.rows.map((row: { key: string }) => row.key)).toEqual([
        lens === 'chats' ? mine.chat : lens === 'tasks' ? String(mine.task) : String(mine.plan),
      ]);
    }
  });
});
