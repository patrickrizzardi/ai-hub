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
 *
 * Past the usual eight on purpose: this unit rewrites money rows (High tier), and the cases beyond
 * eight are rows of three tables (the dry run's, the cross-check's and the backup location's),
 * each case one edge of one contract that its table's comment names the bug for.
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

// input and cache-write tokens, which the incident's figures leave at zero
interface Extra {
  inputTokens?: number;
  cacheCreationTokens?: number;
}

const addState = async (
  sessionId: string,
  time: string,
  [cost, cacheRead, output]: Totals,
  extra: Extra = {},
) => {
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
          inputTokens: extra.inputTokens ?? 0,
          outputTokens: output,
          cacheReadInputTokens: cacheRead,
          cacheCreationInputTokens: extra.cacheCreationTokens ?? 0,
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
  extra: Extra = {},
): Promise<number> => {
  const { default: Usage } = await import('../database/models/Usage');
  const row = await Usage.create({
    accountId,
    sessionId,
    model: 'sonnet',
    resultUuid: crypto.randomUUID(),
    inputTokens: extra.inputTokens ?? 0,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheCreationTokens: extra.cacheCreationTokens ?? 0,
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

const addCall = async (
  sessionId: string,
  time: string,
  id: string,
  u: { i: number; cc: number; cr: number; o: number },
  subpath = '',
) => {
  const { default: SessionMessage } = await import('../database/models/SessionMessage');
  await SessionMessage.create({
    sessionId,
    subpath,
    uuid: crypto.randomUUID(),
    type: 'assistant',
    payload: {
      timestamp: at(time).toISOString(),
      message: {
        id,
        model: 'claude-sonnet-5-5',
        usage: {
          input_tokens: u.i,
          cache_creation_input_tokens: u.cc,
          cache_read_input_tokens: u.cr,
          output_tokens: u.o,
          cache_creation: { ephemeral_1h_input_tokens: u.cc, ephemeral_5m_input_tokens: 0 },
        },
      },
    },
    createdAt: at(time),
  });
};

// Applies as the script does, with the digest of a fresh dry run and no location check: the
// check has its own test, and a test's folder is not on a host mount.
const applyHere = async (sessionId: string, backupPath: string, digest?: string) => {
  const { applyRecompute, planDigest, planRecompute } =
    await import('../modules/claude/usageRecompute');
  const wanted = digest ?? planDigest(await planRecompute([sessionId]));
  return applyRecompute(
    { backupPath, digest: wanted, sessionIds: [sessionId] },
    async () => undefined,
  );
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
    const { planRecompute } = await import('../modules/claude/usageRecompute');
    const sessionId = await seed();
    const before = await stored(sessionId);
    const report = await planRecompute([sessionId]);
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
  // without a backup file or a plan digest.
  test('apply saves the old rows, writes what the dry run showed, and a second run changes nothing', async () => {
    const { applyRecompute, planDigest, planRecompute } =
      await import('../modules/claude/usageRecompute');
    const sessionId = await seedIncident();
    const before = await stored(sessionId);
    const noCheck = async () => undefined;
    await expect(applyRecompute({ sessionIds: [sessionId] }, noCheck)).rejects.toThrow('--backup');
    const backupPath = join(await mkdtemp(join(tmpdir(), 'usage-')), 'backup.jsonl');
    await expect(applyRecompute({ backupPath, sessionIds: [sessionId] }, noCheck)).rejects.toThrow(
      '--plan',
    );

    const digest = planDigest(await planRecompute([sessionId]));
    const applied = await applyRecompute({ backupPath, digest, sessionIds: [sessionId] }, noCheck);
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

    const again = await planRecompute([sessionId]);
    expect(again.sessions[0]?.changed).toEqual([]);
    expect(again.sessions[0]?.skipped).toEqual([]);
  });

  // High tier (money). Bug caught: a call stored as several content-block entries counted once per
  // entry, a subagent's call left out of its turn (the CLI's totals include it), a call from outside
  // the turn counted in, a share priced wrongly, and a transcript-priced row that does not stay put
  // on a second run.
  test('prices a row from its deduplicated calls, subagent included, and leaves it alone after', async () => {
    const { planRecompute } = await import('../modules/claude/usageRecompute');
    const sessionId = await newSession();
    const call = (
      time: string,
      id: string,
      u: { i: number; cc: number; cr: number; o: number },
      subpath = '',
    ) => addCall(sessionId, time, id, u, subpath);
    // the first process: one call, whose price (19020 micros) the cost-state after it carries
    const first = { inputTokens: 10, cacheCreationTokens: 1000 };
    await call('00:07.000', 'msg_first', { i: 10, cc: 1000, cr: 100_000, o: 500 });
    await addRow(sessionId, '00:10.000', [19_020, 100_000, 500], 5000, first);
    await addState(sessionId, '00:12.000', [19_020, 100_000, 500], first);
    // the second turn, 20 s long: one call stored as three content blocks, a subagent's call, and a
    // call from before the turn that no row counts. Its row holds the process's whole running total.
    await call('04:40.000', 'msg_late', { i: 2, cc: 100, cr: 90_000, o: 50 });
    for (const time of ['04:52.000', '04:58.000', '05:03.000']) {
      await call(time, 'msg_main', { i: 2, cc: 300, cr: 50_000, o: 200 });
    }
    await call('04:55.000', 'msg_side', { i: 3, cc: 0, cr: 30_000, o: 100 }, 'subagents/a');
    const whole = { inputTokens: 15, cacheCreationTokens: 1300 };
    await addRow(sessionId, '05:10.000', [31_230, 180_000, 800], 20_000, whole);
    await addState(sessionId, '05:12.000', [31_230, 180_000, 800], whole);

    const report = await planRecompute([sessionId]);
    const [session] = report.sessions;
    expect(session?.skipped).toEqual([]);
    expect(
      session?.changed.map((c) => [
        c.basis,
        c.new.inputTokens,
        c.new.cacheCreationTokens,
        c.new.cacheReadTokens,
        c.new.outputTokens,
        c.new.costMicros,
      ]),
    ).toEqual([['transcript and cost-state', 5, 300, 80_000, 300, 12_210]]);
    // the call before the turn is spend no row holds: 2*2 + 100*4 + 90000*0.1 + 50*10 micros
    expect(session?.unrecorded).toEqual({ calls: 1, costMicros: 9_904 });

    const backupPath = join(await mkdtemp(join(tmpdir(), 'usage-')), 'b.jsonl');
    await applyHere(sessionId, backupPath);
    expect((await stored(sessionId)).map(([cost]) => cost)).toEqual([19_020, 12_210]);
    const again = await planRecompute([sessionId]);
    expect(again.sessions[0]?.changed).toEqual([]);
    expect(again.sessions[0]?.skipped).toEqual([]);
  });

  // One session in the shape of the test above: a first process, then a second turn whose row holds
  // the process's whole running total and whose transcript says the share is 5 input, 300 cache
  // write, 80000 cache read, 300 output, 12210 micros. `states` are the cost-states stored.
  const seedTurn = async (states: Array<[string, Totals, Extra]>): Promise<string> => {
    const sessionId = await newSession();
    const first = { inputTokens: 10, cacheCreationTokens: 1000 };
    await addCall(sessionId, '00:07.000', 'msg_first', { i: 10, cc: 1000, cr: 100_000, o: 500 });
    await addRow(sessionId, '00:10.000', [19_020, 100_000, 500], 5000, first);
    await addCall(sessionId, '04:52.000', 'msg_main', { i: 5, cc: 300, cr: 80_000, o: 300 });
    const whole = { inputTokens: 15, cacheCreationTokens: 1300 };
    await addRow(sessionId, '05:10.000', [31_230, 180_000, 800], 20_000, whole);
    for (const [time, totals, extra] of states) await addState(sessionId, time, totals, extra);
    return sessionId;
  };

  // High tier (money). Bug caught: a change the cost-states contradict made on the transcript's
  // word, a transcript-only change made with nothing independent behind it, and a change the
  // baseline it implies corroborates (a stored cost-state, exactly) refused.
  test.each<[string, Array<[string, Totals, Extra]>, string, string | null]>([
    [
      'the cost-states give another share: left alone',
      [
        ['00:12.000', [19_020, 100_000, 500], { inputTokens: 10, cacheCreationTokens: 900 }],
        ['05:12.000', [31_230, 180_000, 800], { inputTokens: 15, cacheCreationTokens: 1300 }],
      ],
      'the transcript and the cost-states disagree',
      null,
    ],
    [
      'the cost-states cannot judge it and its implied baseline is a stored state: changed',
      [
        ['00:12.000', [19_020, 100_000, 500], { inputTokens: 10, cacheCreationTokens: 1000 }],
        ['04:49.000', [25_000, 150_000, 650], { inputTokens: 12, cacheCreationTokens: 1100 }],
        ['05:12.000', [31_230, 180_000, 800], { inputTokens: 15, cacheCreationTokens: 1300 }],
      ],
      '',
      'transcript and implied baseline',
    ],
    [
      'the cost-states cannot judge it and no stored state is its implied baseline: left alone',
      [
        ['00:12.000', [19_020, 100_000, 500], { inputTokens: 10, cacheCreationTokens: 999 }],
        ['04:49.000', [25_000, 150_000, 650], { inputTokens: 12, cacheCreationTokens: 1100 }],
        ['05:12.000', [31_230, 180_000, 800], { inputTokens: 15, cacheCreationTokens: 1300 }],
      ],
      'the transcript alone says so: no stored cost-state is the baseline it implies',
      null,
    ],
  ])('cross-check: %s', async (_name, states, skipReason, basis) => {
    const { planRecompute } = await import('../modules/claude/usageRecompute');
    const sessionId = await seedTurn(states);
    const [session] = (await planRecompute([sessionId])).sessions;
    const bases: Array<string> = session?.changed.map((c) => c.basis) ?? [];
    expect(bases).toEqual(basis === null ? [] : [basis]);
    expect(session?.skipped.map((k) => k.reason)).toEqual(skipReason === '' ? [] : [skipReason]);
  });

  // High tier (money). Bug caught: a call in two rows' windows credited to both, or to whichever
  // is judged first, so the same spend is subtracted twice from the two inflated rows.
  test('a call in two turns credits neither, and a call in none is listed', async () => {
    const { planRecompute } = await import('../modules/claude/usageRecompute');
    const sessionId = await newSession();
    await addCall(sessionId, '00:02.000', 'msg_a', { i: 2, cc: 0, cr: 1000, o: 10 });
    await addCall(sessionId, '00:08.000', 'msg_both', { i: 2, cc: 0, cr: 1000, o: 10 });
    await addCall(sessionId, '00:15.000', 'msg_b', { i: 2, cc: 0, cr: 1000, o: 10 });
    await addCall(sessionId, '01:00.000', 'msg_none', { i: 2, cc: 0, cr: 1000, o: 10 });
    await addRow(sessionId, '00:10.000', [900_000, 900_000, 900], 15_000);
    await addRow(sessionId, '00:20.000', [900_000, 900_000, 900], 15_000);
    const [session] = (await planRecompute([sessionId])).sessions;
    expect(session?.changed).toEqual([]);
    expect(session?.skipped.map((k) => k.reason)).toEqual(
      Array(2).fill("a call in its turn is also in another row's turn"),
    );
    expect(session?.contested).toBe(1);
    expect(session?.unclaimed.map((c) => c.messageId)).toEqual(['msg_none']);
  });

  // High tier (money). Bug caught: an update that overwrites a row changed since the plan read it,
  // or one that writes the session's other rows before it finds out.
  test('apply refuses a row changed since it was read and writes nothing of its session', async () => {
    const { default: Usage } = await import('../database/models/Usage');
    const { applyPlan, planRecompute } = await import('../modules/claude/usageRecompute');
    const sessionId = await seedIncident();
    const before = await stored(sessionId);
    const plan = await planRecompute([sessionId]);
    const last = plan.sessions[0]?.changed.at(-1);
    expect(plan.sessions[0]?.changed).toHaveLength(4);
    await Usage.update({ costMicros: 1 }, { where: { id: last?.id ?? 0 } });
    const backupPath = join(await mkdtemp(join(tmpdir(), 'usage-')), 'race.jsonl');
    await expect(applyPlan(plan, backupPath)).rejects.toThrow('changed since it was read');
    const after = await stored(sessionId);
    expect(after.slice(0, 6)).toEqual(before.slice(0, 6));
  });

  // High tier (money). Bug caught: a backup written where it goes with the container (its overlay
  // disk, memory, Docker's own storage) and removed by `docker run --rm` after the rows were
  // rewritten, so nothing is left to restore from; and a bind mount refused by mistake.
  test('apply refuses a backup folder that is not on a mount from the host, before it plans', async () => {
    const { applyRecompute, backupLocationProblem } =
      await import('../modules/claude/usageRecompute');
    const mountInfo = [
      '1939 1833 0:65 / / rw,relatime - overlay overlay rw,lowerdir=/var/lib/containerd/x',
      '1948 1939 252:0 /home/patrick/development/ai-hub/backups /app/backups rw,relatime - ext4 /dev/dm-0 rw',
      '1947 1939 0:243 / /dev/shm rw,nosuid - tmpfs shm rw,size=65536k',
      '1951 1939 252:0 /var/lib/docker/volumes/v1/_data /data rw,relatime - ext4 /dev/dm-0 rw',
    ].join('\n');
    expect(
      ['/app/backups', '/app/backups/deep', '/tmp', '/dev/shm', '/data'].map((dir) =>
        backupLocationProblem(mountInfo, dir)?.replace(
          /^.*(overlay|tmpfs|Docker's own storage).*$/,
          '$1',
        ),
      ),
    ).toEqual([undefined, undefined, 'overlay', 'tmpfs', "Docker's own storage"]);
    // through the entry point: /proc is not a host mount, and the refusal comes before any plan
    await expect(
      applyRecompute({ backupPath: '/proc/usage.jsonl', digest: 'unused' }),
    ).rejects.toThrow('Refusing --apply');
  });

  // High tier (money). Bug caught: an apply that re-plans and writes whatever it now finds, not
  // the changes the person read in the dry run.
  test('apply refuses a plan that does not hash to the digest it was given, and writes nothing', async () => {
    const sessionId = await seedIncident();
    const before = await stored(sessionId);
    const backupPath = join(await mkdtemp(join(tmpdir(), 'usage-')), 'never.jsonl');
    await expect(applyHere(sessionId, backupPath, 'f'.repeat(64))).rejects.toThrow('hashes to');
    expect(await stored(sessionId)).toEqual(before);
    await expect(readFile(backupPath)).rejects.toThrow();
  });
});
