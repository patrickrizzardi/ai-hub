import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The usage recompute tool (modules/claude/usageRecompute.ts, run by scripts/recompute-usage.ts)
 * through its entry point, against a scratch database. It rewrites money rows, so High tier. The
 * numbers are the live incident's (session 093ced93, 2026-11-02 20:48 to 20:49): the cost-state
 * entries the CLI stored and the usage rows the old recorder wrote, whose shares the stored
 * assistant messages confirm (56484, 56982, 57188 and 57636 cache-read tokens, one call each).
 */

let db: ScratchDatabase;
let accountId: number;
let userId: number;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { migrate } = await import('../database/migrate');
  await migrate();
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  const user = await User.create({ email: 'r@test.local', password: 'unused', name: 'R' });
  userId = user.id;
  accountId = (await Account.create({ userId: user.id, token: '', weeklyReset: new Date() })).id;
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

// cost in micros, cache-read and output tokens
type Totals = [cost: number, cacheRead: number, output: number];

const at = (time: string): Date => new Date(`2026-11-02T20:${time}Z`);

const newSession = async (): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const id = crypto.randomUUID();
  await Session.create({ id, accountId, userId, parentSessionId: null });
  return id;
};

const addState = async (sessionId: string, time: string, [cost, cacheRead, output]: Totals) => {
  const { default: SessionMessage } = await import('../database/models/SessionMessage');
  await SessionMessage.create({
    sessionId,
    subpath: '',
    uuid: null,
    type: 'cost-state',
    payload: {
      type: 'cost-state',
      modelUsage: {
        'claude-sonnet-5-5': {
          inputTokens: 0,
          outputTokens: output,
          cacheReadInputTokens: cacheRead,
          cacheCreationInputTokens: 0,
          webSearchRequests: 0,
          costUSD: cost / 1_000_000,
        },
      },
    },
    createdAt: at(time),
  });
};

const addRow = async (
  sessionId: string,
  time: string,
  [cost, cacheRead, output]: Totals,
  durationMs = 1500,
): Promise<number> => {
  const { default: Usage } = await import('../database/models/Usage');
  const row = await Usage.create({
    accountId,
    sessionId,
    model: 'sonnet',
    resultUuid: crypto.randomUUID(),
    inputTokens: 0,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheCreationTokens: 0,
    costMicros: cost,
    thinkingTokens: 0,
    webSearchRequests: 0,
    durationMs,
    durationApiMs: durationMs,
    numTurns: 1,
    isError: false,
    createdAt: at(time),
  });
  return row.id;
};

const stored = async (sessionId: string): Promise<Array<Totals>> => {
  const { default: Usage } = await import('../database/models/Usage');
  const rows = await Usage.findAll({ where: { sessionId }, order: [['id', 'ASC']] });
  return rows.map((r) => [r.costMicros, r.cacheReadTokens, r.outputTokens]);
};

// The cost-state entries of the incident, and the three rows before it that are shares.
const states: Array<[string, Totals]> = [
  ['48:09.875', [547_074, 723_442, 26_069]],
  ['48:33.606', [555_839, 776_930, 26_251]],
  ['48:56.513', [603_683, 995_988, 27_804]],
  ['49:00.412', [571_793, 890_167, 26_514]],
  ['49:03.917', [619_492, 1_110_158, 28_074]],
  ['49:06.863', [588_152, 1_004_757, 26_824]],
  ['49:10.461', [635_776, 1_225_678, 28_356]],
];
const shares: Array<[string, Totals]> = [
  ['48:09.000', [547_074, 723_442, 26_069]],
  ['48:33.000', [8_765, 53_488, 182]],
  ['48:54.700', [47_844, 219_058, 1_553]],
];
// The four rows the old recorder stored whole, alternating between two stale baselines, and what
// each is once counted from the totals its process was handed.
const whole: Array<[string, Totals, Totals]> = [
  ['48:58.700', [563_997, 833_414, 26_394], [8_158, 56_484, 143]],
  ['49:02.200', [611_499, 1_052_970, 27_933], [7_816, 56_982, 129]],
  ['49:05.100', [579_852, 947_355, 26_662], [8_059, 57_188, 148]],
  ['49:08.700', [627_681, 1_167_794, 28_217], [8_189, 57_636, 143]],
];

const seedIncident = async (): Promise<string> => {
  const id = await newSession();
  for (const [time, totals] of states) await addState(id, time, totals);
  for (const [time, totals] of shares) await addRow(id, time, totals);
  for (const [time, totals] of whole) await addRow(id, time, totals);
  return id;
};

describe('the usage recompute', () => {
  // High tier (money). Bug caught: a dry run that writes; a stale-baseline row left whole or
  // counted from the wrong cost-state (the other series' or the previous process's); a row that
  // was already a share rewritten; a session with no cost-state guessed at.
  test.each<[string, () => Promise<string>, Array<Totals>, Array<Totals>, string | null]>([
    [
      'rows stored whole under alternating stale baselines come out as one call each',
      seedIncident,
      whole.map(([, total]) => total),
      whole.map(([, , share]) => share),
      null,
    ],
    [
      'a session the recorder got right is left identical',
      async () => {
        const id = await newSession();
        for (const [time, totals] of states.slice(0, 3)) await addState(id, time, totals);
        for (const [time, totals] of shares) await addRow(id, time, totals);
        return id;
      },
      [],
      [],
      null,
    ],
    [
      'a session with no cost-state is skipped and listed',
      async () => {
        const id = await newSession();
        await addRow(id, '48:58.700', [563_997, 833_414, 26_394]);
        return id;
      },
      [],
      [],
      'the session has no cost-state entry',
    ],
  ])('dry run: %s', async (_name, seed, olds, news, skipReason) => {
    const { recomputeUsage } = await import('../modules/claude/usageRecompute');
    const sessionId = await seed();
    const before = await stored(sessionId);
    const report = await recomputeUsage({ sessionIds: [sessionId] });
    const [session] = report.sessions;
    const pair = (c: { cost: number; cacheRead: number; output: number }): Totals => [
      c.cost,
      c.cacheRead,
      c.output,
    ];
    const view = (t: { costMicros: number; cacheReadTokens: number; outputTokens: number }) =>
      pair({ cost: t.costMicros, cacheRead: t.cacheReadTokens, output: t.outputTokens });
    expect(session?.changed.map((c) => view(c.old))).toEqual(olds);
    expect(session?.changed.map((c) => view(c.new))).toEqual(news);
    expect(session?.skipped.map((k) => k.reason)).toEqual(skipReason === null ? [] : [skipReason]);
    // a dry run writes nothing
    expect(await stored(sessionId)).toEqual(before);
  });

  // High tier (money). Bug caught: an apply that leaves the old rows unsaved, a row rewritten to
  // something other than the dry run showed, a second run that changes rows again, and an apply
  // without a backup file.
  test('apply saves the old rows, writes what the dry run showed, and a second run changes nothing', async () => {
    const { recomputeUsage } = await import('../modules/claude/usageRecompute');
    const sessionId = await seedIncident();
    const before = await stored(sessionId);
    await expect(recomputeUsage({ apply: true, sessionIds: [sessionId] })).rejects.toThrow(
      '--backup',
    );

    const backupPath = join(await mkdtemp(join(tmpdir(), 'usage-')), 'backup.jsonl');
    const applied = await recomputeUsage({ apply: true, backupPath, sessionIds: [sessionId] });
    expect(applied.sessions[0]?.changed).toHaveLength(4);
    const kept = before.slice(0, 3);
    expect(await stored(sessionId)).toEqual([...kept, ...whole.map(([, , share]) => share)]);
    const backed = (await readFile(backupPath, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(backed.map((b) => [b.costMicros, b.cacheReadTokens, b.outputTokens])).toEqual(
      whole.map(([, total]) => total),
    );

    const again = await recomputeUsage({ sessionIds: [sessionId] });
    expect(again.sessions[0]?.changed).toEqual([]);
    expect(again.sessions[0]?.skipped).toEqual([]);
  });
});
