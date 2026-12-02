import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The context backfill (modules/claude/contextBackfill.ts, run by scripts/backfill-context-tokens.ts)
 * through its entry point, against a scratch database. It rewrites stored context sizes and the
 * run peaks built from them, so High tier (data integrity). Bug caught: sessions and scheduled runs
 * showing a context past the window ("Largest context 154%") because they stored a turn's
 * cumulative usage; and the opposite harm, a backfill that lowers or raises a row it should not.
 */

let db: ScratchDatabase;
let accountId: number;
let userId: number;
let scoutId: number;
let runBackfill: typeof import('../modules/claude/contextBackfill').runBackfill;
let judgeSession: typeof import('../modules/claude/contextBackfill').judgeSession;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  const { default: Agent } = await import('../database/models/Agent');
  const user = await User.create({ email: 'b@test.local', password: 'unused', name: 'B' });
  userId = user.id;
  accountId = (await Account.create({ userId, name: 'Claude', weeklyReset: new Date() })).id;
  scoutId = (
    await Agent.create({
      userId,
      name: 'Scout',
      definition: 'Scout',
      defaultModel: 'haiku',
      defaultEffort: 'low',
    })
  ).id;
  ({ runBackfill, judgeSession } = await import('../modules/claude/contextBackfill'));
});

afterAll(async () => {
  await db.stop();
});

const WINDOW = 200_000;

interface Counts {
  input: number;
  cacheRead: number;
  cacheCreation?: number;
  output: number;
}

// The usage of a call with a server-side tool loop: the top level is the sum of the iterations.
const inflatedUsage = (last: Counts) => ({
  input_tokens: last.input * 3,
  cache_read_input_tokens: last.cacheRead * 3,
  cache_creation_input_tokens: (last.cacheCreation ?? 0) * 3,
  output_tokens: last.output * 3,
  iterations: [
    {
      type: 'compaction',
      input_tokens: 9,
      cache_read_input_tokens: 9,
      cache_creation_input_tokens: 9,
      output_tokens: 9,
    },
    ...[0, 1].map(() => ({
      type: 'message',
      input_tokens: last.input,
      cache_read_input_tokens: last.cacheRead,
      cache_creation_input_tokens: last.cacheCreation ?? 0,
      output_tokens: last.output,
    })),
  ],
});

const plainUsage = (c: Counts) => ({
  input_tokens: c.input,
  cache_read_input_tokens: c.cacheRead,
  cache_creation_input_tokens: c.cacheCreation ?? 0,
  output_tokens: c.output,
});

const newSession = async (
  contextTokens: number | null,
  parentSessionId: string | null = null,
): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const id = crypto.randomUUID();
  await Session.create({
    id,
    accountId,
    userId,
    agentId: scoutId,
    parentSessionId,
    contextTokens,
    contextWindow: WINDOW,
  });
  return id;
};

const addEntry = async (
  sessionId: string,
  usage: unknown,
  { type = 'assistant', subpath = '', model = 'claude-haiku-4-5' } = {},
) => {
  const { default: SessionMessage } = await import('../database/models/SessionMessage');
  await SessionMessage.create({
    sessionId,
    subpath,
    uuid: crypto.randomUUID(),
    type,
    payload: { type, message: { id: crypto.randomUUID(), model, usage } },
  });
};

const storedContext = async (id: string): Promise<number | null> => {
  const { default: Session } = await import('../database/models/Session');
  return (await Session.findByPk(id))?.contextTokens ?? null;
};

const newRun = async (
  sessionId: string,
  peak: number,
  settledAt: Date | null = new Date(),
): Promise<number> => {
  const { default: ScheduledRun } = await import('../database/models/ScheduledRun');
  const run = await ScheduledRun.create({
    jobId: null,
    userId,
    jobName: 'Stale branches',
    agentName: 'Scout',
    projectName: null,
    dueAt: new Date(),
    status: 'ran',
    startedAt: new Date(),
    sessionId,
    settledAt,
    outcome: settledAt === null ? null : 'nothingFound',
    peakContextTokens: peak,
    peakContextWindow: WINDOW,
    peakContextAgentName: 'Scout',
  });
  return run.id;
};

const storedPeak = async (id: number): Promise<number | null> => {
  const { default: ScheduledRun } = await import('../database/models/ScheduledRun');
  return (await ScheduledRun.findByPk(id))?.peakContextTokens ?? null;
};

describe('context backfill', () => {
  test('an inflated session is lowered to its last sampling iteration, nothing else touched', async () => {
    const id = await newSession(309_000);
    await addEntry(id, plainUsage({ input: 1, cacheRead: 5, output: 1 }));
    await addEntry(
      id,
      inflatedUsage({ input: 4, cacheRead: 100_000, cacheCreation: 50, output: 46 }),
    );
    const { default: Session } = await import('../database/models/Session');
    const before = (await Session.findByPk(id))?.updatedAt;

    const report = await runBackfill(true);

    expect(report.sessionChanges).toEqual([
      { id, agentName: 'Scout', window: WINDOW, old: 309_000, new: 100_100 },
    ]);
    expect(await storedContext(id)).toBe(100_100);
    // updatedAt doubles as last-active
    expect((await Session.findByPk(id))?.updatedAt).toEqual(before);
  });

  test('a recomputed value higher than the stored one is not written, and is listed', async () => {
    const id = await newSession(1_000);
    await addEntry(id, plainUsage({ input: 4, cacheRead: 50_000, output: 20 }));

    const report = await runBackfill(true);

    expect(await storedContext(id)).toBe(1_000);
    expect(report.sessionSkips).toContainEqual({
      id,
      agentName: 'Scout',
      window: WINDOW,
      old: 1_000,
      recomputed: 50_024,
      reason: 'the recomputed context is higher than the stored one',
    });
  });

  test('a session with no main-transcript entry, or only a subagent or synthetic one, is skipped', async () => {
    const bare = await newSession(180_000);
    const other = await newSession(180_000);
    await addEntry(other, plainUsage({ input: 1, cacheRead: 1, output: 1 }), {
      subpath: 'agent-1',
    });
    await addEntry(other, plainUsage({ input: 0, cacheRead: 0, output: 0 }), {
      model: '<synthetic>',
    });

    const report = await runBackfill(true);

    for (const id of [bare, other]) {
      expect(await storedContext(id)).toBe(180_000);
      expect(report.sessionSkips).toContainEqual(
        expect.objectContaining({ id, recomputed: null, reason: 'no transcript entry' }),
      );
    }
  });

  test('a settled run’s peak is recomputed from its tree and lowered, an unsettled one is not read', async () => {
    const root = await newSession(120_000);
    const child = await newSession(400_000, root);
    await addEntry(root, plainUsage({ input: 1, cacheRead: 120_000, output: 0 }));
    await addEntry(child, inflatedUsage({ input: 2, cacheRead: 60_000, output: 8 }));
    const settled = await newRun(root, 400_000);
    const openRoot = await newSession(400_000);
    await addEntry(openRoot, plainUsage({ input: 1, cacheRead: 1, output: 1 }));
    const open = await newRun(openRoot, 400_000, null);

    const report = await runBackfill(true);

    expect(await storedPeak(settled)).toBe(120_000);
    expect(await storedPeak(open)).toBe(400_000);
    expect(report.runChanges).toContainEqual({
      id: settled,
      jobName: 'Stale branches',
      old: { tokens: 400_000, window: WINDOW, agentName: 'Scout' },
      new: { tokens: 120_000, window: WINDOW, agentName: 'Scout' },
    });
  });

  // Bug caught (High, data integrity): a run's peak is a snapshot taken at settle; recomputing it
  // from current contexts would lower a legitimate peak when its sessions ran on or were deleted.
  test('a settled run whose sessions dropped for another reason keeps its stored peak', async () => {
    const root = await newSession(30_000);
    await addEntry(root, plainUsage({ input: 1, cacheRead: 29_998, output: 1 }));
    const gone = await newSession(300_000, root);
    const { default: Session } = await import('../database/models/Session');
    await Session.destroy({ where: { id: gone } });
    const run = await newRun(root, 300_000);

    const report = await runBackfill(true);

    expect(await storedContext(root)).toBe(30_000);
    expect(await storedPeak(run)).toBe(300_000);
    expect(report.runChanges.map(({ id }) => id)).not.toContain(run);
    expect(report.runSkips.map(({ id }) => id)).not.toContain(run);
  });

  test('a dry run reports the same changes and writes nothing', async () => {
    const root = await newSession(250_000);
    await addEntry(root, inflatedUsage({ input: 3, cacheRead: 70_000, output: 7 }));
    const run = await newRun(root, 250_000);

    const dry = await runBackfill(false);

    expect(dry.applied).toBe(false);
    expect(dry.sessionChanges).toContainEqual(expect.objectContaining({ id: root, new: 70_010 }));
    expect(dry.runChanges).toContainEqual(
      expect.objectContaining({ id: run, new: expect.objectContaining({ tokens: 70_010 }) }),
    );
    expect(await storedContext(root)).toBe(250_000);
    expect(await storedPeak(run)).toBe(250_000);

    const applied = await runBackfill(true);
    expect(applied.sessionChanges.map(({ id }) => id)).toContain(root);
    expect(await storedContext(root)).toBe(70_010);
    // idempotent: what is lowered is not lowered again
    expect((await runBackfill(true)).sessionChanges.map(({ id }) => id)).not.toContain(root);
  });
});

describe('judging a session', () => {
  const row = (usage: unknown, contextTokens = 500_000) => ({
    id: 's',
    agentName: null,
    contextTokens,
    contextWindow: WINDOW,
    usage,
    hasEntry: usage !== null,
  });

  // The tracker's rule for a usage with no iterations: the top-level counts, output included.
  test('a usage with no iterations is its top-level counts', () => {
    expect(
      judgeSession(row(plainUsage({ input: 3, cacheRead: 100, cacheCreation: 10, output: 5 }))),
    ).toEqual({ kind: 'lower', recomputed: 118 });
  });

  test('an equal value is left alone unlisted, an unreadable usage is skipped', () => {
    expect(judgeSession(row(plainUsage({ input: 1, cacheRead: 1, output: 1 }), 3))).toEqual({
      kind: 'equal',
    });
    expect(judgeSession(row({ input_tokens: 'many' }))).toEqual({
      kind: 'skip',
      recomputed: null,
      reason: 'its last transcript entry has no readable usage',
    });
  });
});
