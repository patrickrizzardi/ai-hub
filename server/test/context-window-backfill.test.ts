import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The context window backfill (modules/claude/contextWindowBackfill.ts, run by
 * scripts/backfill-context-window.ts) through its entry point, against a scratch database. It
 * rewrites stored windows, so High tier (data integrity). Bug caught: sessions and scheduled runs
 * showing a context past the window ("Largest context 154%") because a Haiku 5.5 session (1M) was
 * stored with 200k; and the opposite harm, a backfill that writes a window it should not, touches
 * a token count, or guesses a run's peak session.
 */

let db: ScratchDatabase;
let accountId: number;
let userId: number;
let scoutId: number;
let runBackfill: typeof import('../modules/claude/contextWindowBackfill').runBackfill;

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
  ({ runBackfill } = await import('../modules/claude/contextWindowBackfill'));
});

afterAll(async () => {
  await db.stop();
});

const OLD_WINDOW = 200_000;
const HAIKU_5_5 = 'claude-haiku-5-5';
const HAIKU_4_5 = 'claude-haiku-4-5';

const newSession = async (
  contextTokens: number,
  parentSessionId: string | null = null,
  contextWindow = OLD_WINDOW,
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
    contextWindow,
  });
  return id;
};

const addEntry = async (
  sessionId: string,
  model: string,
  { type = 'assistant', subpath = '' } = {},
) => {
  const { default: SessionMessage } = await import('../database/models/SessionMessage');
  await SessionMessage.create({
    sessionId,
    subpath,
    uuid: crypto.randomUUID(),
    type,
    payload: { type, message: { id: crypto.randomUUID(), model, usage: { input_tokens: 1 } } },
  });
};

const stored = async (id: string) => {
  const { default: Session } = await import('../database/models/Session');
  const session = await Session.findByPk(id);
  return { tokens: session?.contextTokens, window: session?.contextWindow };
};

const newRun = async (
  sessionId: string | null,
  peak: number,
  settledAt: Date | null = new Date(),
  window = OLD_WINDOW,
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
    peakContextWindow: window,
    peakContextAgentName: 'Scout',
  });
  return run.id;
};

const storedPeak = async (id: number) => {
  const { default: ScheduledRun } = await import('../database/models/ScheduledRun');
  const run = await ScheduledRun.findByPk(id);
  return { tokens: run?.peakContextTokens, window: run?.peakContextWindow };
};

describe('context window backfill', () => {
  test('a haiku 5.5 session stored at 200k gets 1M, a haiku 4.5 one stays, tokens and updatedAt untouched', async () => {
    const wrong = await newSession(308_545);
    // the last real entry decides; a later synthetic one (an interrupt notice) names no real model
    await addEntry(wrong, HAIKU_4_5);
    await addEntry(wrong, HAIKU_5_5);
    await addEntry(wrong, '<synthetic>');
    const right = await newSession(150_000);
    await addEntry(right, HAIKU_4_5);
    const { default: Session } = await import('../database/models/Session');
    const before = (await Session.findByPk(wrong))?.updatedAt;

    const report = await runBackfill(true);

    expect(report.sessionChanges).toContainEqual({
      id: wrong,
      agentName: 'Scout',
      tokens: 308_545,
      model: HAIKU_5_5,
      oldWindow: 200_000,
      newWindow: 1_000_000,
    });
    expect(report.sessionChanges.map(({ id }) => id)).not.toContain(right);
    expect(await stored(wrong)).toEqual({ tokens: 308_545, window: 1_000_000 });
    expect(await stored(right)).toEqual({ tokens: 150_000, window: 200_000 });
    // updatedAt doubles as last-active
    expect((await Session.findByPk(wrong))?.updatedAt).toEqual(before);
  });

  test('a session with no main-transcript entry, or only a subagent or synthetic one, is listed and left alone', async () => {
    const bare = await newSession(180_000);
    const other = await newSession(180_000);
    await addEntry(other, HAIKU_5_5, { subpath: 'agent-1' });
    await addEntry(other, '<synthetic>');

    const report = await runBackfill(true);

    for (const id of [bare, other]) {
      expect((await stored(id)).window).toBe(200_000);
      expect(report.sessionSkips).toContainEqual({
        id,
        agentName: 'Scout',
        tokens: 180_000,
        window: 200_000,
        reason: 'no transcript entry',
      });
    }
  });

  test('a settled run’s window follows its peak session, found by its tokens; its tokens stay', async () => {
    const root = await newSession(10_000);
    await addEntry(root, HAIKU_5_5);
    const peak = await newSession(308_545, root);
    await addEntry(peak, HAIKU_5_5);
    const run = await newRun(root, 308_545);
    const rightRoot = await newSession(100_000, null, 1_000_000);
    await addEntry(rightRoot, HAIKU_5_5);
    const alreadyRight = await newRun(rightRoot, 100_000, new Date(), 1_000_000);
    // an unsettled run is not read
    const openRoot = await newSession(120_000);
    await addEntry(openRoot, HAIKU_5_5);
    const open = await newRun(openRoot, 120_000, null);

    const report = await runBackfill(true);

    expect(report.runChanges).toContainEqual({
      id: run,
      jobName: 'Stale branches',
      agentName: 'Scout',
      tokens: 308_545,
      peakSessionId: peak,
      oldWindow: 200_000,
      newWindow: 1_000_000,
    });
    expect(await storedPeak(run)).toEqual({ tokens: 308_545, window: 1_000_000 });
    expect(report.runChanges.map(({ id }) => id)).not.toContain(alreadyRight);
    expect((await storedPeak(alreadyRight)).window).toBe(1_000_000);
    expect(await storedPeak(open)).toEqual({ tokens: 120_000, window: 200_000 });
  });

  // Bug caught (High, data integrity): guessing a peak session writes another session's window
  // onto a run.
  test('a run whose peak session is ambiguous, gone, or has no judgeable transcript is listed and left alone', async () => {
    const ambiguousRoot = await newSession(210_000);
    await addEntry(ambiguousRoot, HAIKU_5_5);
    const twin = await newSession(210_000, ambiguousRoot);
    await addEntry(twin, HAIKU_5_5);
    const ambiguous = await newRun(ambiguousRoot, 210_000);

    const goneRoot = await newSession(10_000);
    await addEntry(goneRoot, HAIKU_5_5);
    const goneChild = await newSession(260_000, goneRoot);
    const { default: Session } = await import('../database/models/Session');
    await Session.destroy({ where: { id: goneChild } });
    const gone = await newRun(goneRoot, 260_000);
    const noRoot = await newRun(null, 270_000);

    const unjudgedRoot = await newSession(280_000);
    const unjudged = await newRun(unjudgedRoot, 280_000);

    const report = await runBackfill(true);

    const listed = new Map(report.runSkips.map(({ id, reason }) => [id, reason]));
    expect(listed.get(ambiguous)).toBe('2 sessions of its tree have its peak context');
    expect(listed.get(gone)).toBe('no session of its tree has its peak context');
    expect(listed.get(noRoot)).toBe('its root session is gone');
    expect(listed.get(unjudged)).toContain('no model in its transcript to judge by');
    for (const id of [ambiguous, gone, noRoot, unjudged]) {
      expect((await storedPeak(id)).window).toBe(200_000);
      expect(report.runChanges.map(({ id: changed }) => changed)).not.toContain(id);
    }
  });

  // Bug caught (High, data integrity): peakContextAgentName is a snapshot, so requiring it to match
  // skips a run whose agent was renamed since it settled; it only narrows twins.
  test('a run whose peak agent was renamed is still corrected, and the name picks between twins', async () => {
    const { default: Agent } = await import('../database/models/Agent');
    const { default: Session } = await import('../database/models/Session');
    const renamed = await Agent.create({
      userId,
      name: 'Scout renamed',
      definition: 'Scout',
      defaultModel: 'haiku',
      defaultEffort: 'low',
    });
    const renamedRoot = await newSession(10_000);
    await addEntry(renamedRoot, HAIKU_5_5);
    const renamedPeak = await newSession(311_111, renamedRoot);
    await addEntry(renamedPeak, HAIKU_5_5);
    await Session.update({ agentId: renamed.id }, { where: { id: renamedPeak } });
    const renamedRun = await newRun(renamedRoot, 311_111);

    const twinRoot = await newSession(10_000);
    await addEntry(twinRoot, HAIKU_5_5);
    const otherTwin = await newSession(322_222, twinRoot);
    await addEntry(otherTwin, HAIKU_4_5);
    await Session.update({ agentId: renamed.id }, { where: { id: otherTwin } });
    const namedTwin = await newSession(322_222, twinRoot);
    await addEntry(namedTwin, HAIKU_5_5);
    const twinRun = await newRun(twinRoot, 322_222);

    const report = await runBackfill(true);

    expect(report.runChanges).toContainEqual(
      expect.objectContaining({ id: renamedRun, peakSessionId: renamedPeak, newWindow: 1_000_000 }),
    );
    expect(report.runChanges).toContainEqual(
      expect.objectContaining({ id: twinRun, peakSessionId: namedTwin, newWindow: 1_000_000 }),
    );
    expect(await storedPeak(renamedRun)).toEqual({ tokens: 311_111, window: 1_000_000 });
  });

  test('a dry run reports the same changes and writes nothing, and apply is idempotent', async () => {
    const root = await newSession(250_000);
    await addEntry(root, HAIKU_5_5);
    const run = await newRun(root, 250_000);

    const dry = await runBackfill(false);

    expect(dry.applied).toBe(false);
    expect(dry.sessionChanges).toContainEqual(expect.objectContaining({ id: root }));
    expect(dry.runChanges).toContainEqual(
      expect.objectContaining({ id: run, newWindow: 1_000_000 }),
    );
    expect(await stored(root)).toEqual({ tokens: 250_000, window: 200_000 });
    expect(await storedPeak(run)).toEqual({ tokens: 250_000, window: 200_000 });

    const applied = await runBackfill(true);
    expect(applied.sessionChanges.map(({ id }) => id)).toContain(root);
    expect(applied.runChanges.map(({ id }) => id)).toContain(run);
    expect(await stored(root)).toEqual({ tokens: 250_000, window: 1_000_000 });
    expect(await storedPeak(run)).toEqual({ tokens: 250_000, window: 1_000_000 });

    const again = await runBackfill(true);
    expect(again.sessionChanges.map(({ id }) => id)).not.toContain(root);
    expect(again.runChanges.map(({ id }) => id)).not.toContain(run);
  });
});
