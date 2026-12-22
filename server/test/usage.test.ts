import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { SDKResultMessage, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The usage rows a result is recorded as (modules/claude/usage.ts), through recordUsage and the
 * session store the CLI loads its transcript from, against a scratch database. A result's
 * modelUsage counts from the totals its process was handed, so a row holds the result's own share.
 * The numbers are the live incident's (session 093ced93, 2026-11-02 20:48 to 20:49), where each
 * turn was a new process started before the previous turn's cost-state entry was stored: a
 * result's cumulative total then counted from the entry before that one, and every other row was
 * stored whole.
 */

let db: ScratchDatabase;
let accountId: number;
let userId: number;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  const user = await User.create({ email: 'u@test.local', password: 'unused', name: 'U' });
  userId = user.id;
  accountId = (await Account.create({ userId: user.id, name: 'Claude', weeklyReset: new Date() }))
    .id;
});

afterAll(async () => {
  await db.stop();
});

const newSession = async (): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const id = crypto.randomUUID();
  await Session.create({ id, accountId, userId, parentSessionId: null });
  return id;
};

// Cumulative counters of one model, in micros and tokens.
interface Totals {
  cost: number;
  cacheRead: number;
  output: number;
  // absent from a result of a CLI that does not record it
  thinking?: number;
}

const MODEL_ID = 'claude-sonnet-5-5';

const modelUsage = ({ cost, cacheRead, output, thinking }: Totals): Record<string, unknown> => ({
  inputTokens: 0,
  outputTokens: output,
  cacheReadInputTokens: cacheRead,
  cacheCreationInputTokens: 0,
  webSearchRequests: 0,
  ...(thinking === undefined ? {} : { thinkingTokens: thinking }),
  costUSD: cost / 1_000_000,
  contextWindow: 1_000_000,
  maxOutputTokens: 64_000,
});

const resultOf = (reported: Totals, uuid = crypto.randomUUID()): SDKResultMessage =>
  ({
    type: 'result',
    subtype: 'success',
    is_error: false,
    terminal_reason: 'completed',
    duration_ms: 1300,
    duration_api_ms: 1200,
    num_turns: 1,
    modelUsage: { [MODEL_ID]: modelUsage(reported) },
    uuid,
  }) as unknown as SDKResultMessage;

const costState = (totals: Totals): SessionStoreEntry => ({
  type: 'cost-state',
  totalCostUSD: totals.cost / 1_000_000,
  modelUsage: { [MODEL_ID]: modelUsage(totals) },
});

interface Step {
  // the totals the process was handed with its transcript; null for a session with none
  handed: Totals | null;
  // what its result reports
  reported: Totals;
}

// The four rows of the incident, in order: the totals each process was handed (a cost-state entry
// two turns old) and the totals its result reported. Each turn made one API call, whose
// cache-read and output tokens the stored assistant messages give: 56484 and 143, 56982 and 129,
// 57188 and 148, 57636 and 143.
const incident: Array<Step> = [
  {
    handed: { cost: 555_839, cacheRead: 776_930, output: 26_251 },
    reported: { cost: 563_997, cacheRead: 833_414, output: 26_394 },
  },
  {
    handed: { cost: 603_683, cacheRead: 995_988, output: 27_804 },
    reported: { cost: 611_499, cacheRead: 1_052_970, output: 27_933 },
  },
  {
    handed: { cost: 571_793, cacheRead: 890_167, output: 26_514 },
    reported: { cost: 579_852, cacheRead: 947_355, output: 26_662 },
  },
  {
    handed: { cost: 619_492, cacheRead: 1_110_158, output: 28_074 },
    reported: { cost: 627_681, cacheRead: 1_167_794, output: 28_217 },
  },
];

describe('the row a result is recorded as', () => {
  // High tier (money). Bug caught: a row holding a process's whole running total instead of the
  // result's own share, which summed to about ten times the real spend when turns followed one
  // another closely; or a first result, a restarted counter, or a result after a long idle
  // stretch recorded short or negative.
  test.each<[string, Array<Step>, Array<Totals>]>([
    [
      'the first result of a session counts from zero',
      [{ handed: null, reported: { cost: 27_570, cacheRead: 104_587, output: 1_114 } }],
      [{ cost: 27_570, cacheRead: 104_587, output: 1_114 }],
    ],
    [
      'a result in a resumed process counts from the totals it was handed',
      [incident[0] as Step],
      [{ cost: 8_158, cacheRead: 56_484, output: 143 }],
    ],
    [
      'turns started before each other totals were stored hold one call each, not their running totals',
      incident,
      [
        { cost: 8_158, cacheRead: 56_484, output: 143 },
        { cost: 7_816, cacheRead: 56_982, output: 129 },
        { cost: 8_059, cacheRead: 57_188, output: 148 },
        { cost: 8_189, cacheRead: 57_636, output: 143 },
      ],
    ],
    [
      'a counter that restarted (a zeroed or cleared process) records what it reports',
      [
        {
          handed: { cost: 600_000, cacheRead: 1_000_000, output: 20_000 },
          reported: { cost: 5_000, cacheRead: 60_000, output: 100 },
        },
      ],
      [{ cost: 5_000, cacheRead: 60_000, output: 100 }],
    ],
  ])('%s', async (_name, steps, expected) => {
    const { baselineFrom, recordUsage } = await import('../modules/claude/usage');
    const { default: Usage } = await import('../database/models/Usage');
    const sessionId = await newSession();
    let total = 0;
    for (const { handed, reported } of steps) {
      const turn = await recordUsage(
        resultOf(reported),
        { id: sessionId, accountId },
        baselineFrom(handed === null ? [] : [costState(handed)]),
      );
      total += turn.turnMicros;
      expect(turn.totalMicros).toBe(total);
    }
    const rows = await Usage.findAll({ where: { sessionId }, order: [['id', 'ASC']] });
    expect(
      rows.map((row) => ({
        cost: row.costMicros,
        cacheRead: row.cacheReadTokens,
        output: row.outputTokens,
      })),
    ).toEqual(expected);
  });

  // High tier (money). Bug caught: one counter reading below its baseline (thinkingTokens, absent
  // from a result of a CLI that does not record it) restarting every counter of the family, so
  // each row held the process's whole running total instead of the result's share.
  test('a single counter reading low does not restart the family', async () => {
    const { baselineFrom, recordUsage } = await import('../modules/claude/usage');
    const { default: Usage } = await import('../database/models/Usage');
    const sessionId = await newSession();
    await recordUsage(
      resultOf({ cost: 610_000, cacheRead: 1_050_000, output: 20_200 }),
      { id: sessionId, accountId },
      baselineFrom([
        costState({ cost: 600_000, cacheRead: 1_000_000, output: 20_000, thinking: 5_000 }),
      ]),
    );
    const [row] = await Usage.findAll({ where: { sessionId } });
    expect(row).toMatchObject({
      costMicros: 10_000,
      cacheReadTokens: 50_000,
      outputTokens: 200,
      thinkingTokens: 0,
    });
  });

  // High tier (money). Bug caught: after a result that omitted a counter, the next result counting
  // that counter from the lower total again and recording the whole of it as its own share.
  test('a counter that read low and returns is counted from its highest total', async () => {
    const { trackUsage } = await import('../modules/claude/usage');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const { default: Usage } = await import('../database/models/Usage');
    const sessionId = await newSession();
    await sessionStore.append({ projectKey: 'p', sessionId }, [
      costState({ cost: 600_000, cacheRead: 1_000_000, output: 20_000, thinking: 5_000 }),
    ]);
    const tracked = trackUsage(sessionStore);
    await tracked.store.load({ projectKey: 'p', sessionId });
    const session = { id: sessionId, accountId };
    await tracked.record(
      resultOf({ cost: 610_000, cacheRead: 1_050_000, output: 20_200 }),
      session,
    );
    await tracked.record(
      resultOf({ cost: 620_000, cacheRead: 1_100_000, output: 20_400, thinking: 5_100 }),
      session,
    );
    const rows = await Usage.findAll({ where: { sessionId }, order: [['id', 'ASC']] });
    expect(rows.map((row) => row.thinkingTokens)).toEqual([0, 100]);
  });

  // High tier (idempotency of a retried write). Bug caught: a retried write of the same result
  // adding its share a second time.
  test('a result written twice is recorded once', async () => {
    const { trackUsage } = await import('../modules/claude/usage');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const { default: Usage } = await import('../database/models/Usage');
    const sessionId = await newSession();
    const [{ handed, reported }] = incident as [Step];
    await sessionStore.append({ projectKey: 'p', sessionId }, [costState(handed as Totals)]);
    const tracked = trackUsage(sessionStore);
    await tracked.store.load({ projectKey: 'p', sessionId });
    const result = resultOf(reported);
    await tracked.record(result, { id: sessionId, accountId });
    const again = await tracked.record(result, { id: sessionId, accountId });
    expect(again.totalMicros).toBe(8_158);
    expect(await Usage.count({ where: { sessionId } })).toBe(1);
  });
});

describe('the results of one CLI process', () => {
  const recordedCosts = async (sessionId: string): Promise<Array<number>> => {
    const { default: Usage } = await import('../database/models/Usage');
    const rows = await Usage.findAll({ where: { sessionId }, order: [['id', 'ASC']] });
    return rows.map((row) => row.costMicros);
  };

  // High tier (money). Bug caught: the baseline taken from the first cost-state entry of the
  // transcript (or from an entry that is not a cost-state), or a subagent transcript replacing the
  // main one's, or a reload of the transcript replacing the baseline, each of which shifts every
  // row of the process by an old turn's worth.
  test('count from the last cost-state of the main transcript the store handed over', async () => {
    const { trackUsage } = await import('../modules/claude/usage');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const sessionId = await newSession();
    const tracked = trackUsage(sessionStore);
    await sessionStore.append(
      { projectKey: 'p', sessionId },
      [
        { type: 'user', uuid: crypto.randomUUID() },
        costState({ cost: 555_839, cacheRead: 776_930, output: 26_251 }),
        { type: 'assistant', uuid: crypto.randomUUID() },
        costState({ cost: 603_683, cacheRead: 995_988, output: 27_804 }),
        { type: 'last-prompt', sessionId },
      ].map((entry) => entry as SessionStoreEntry),
    );
    await sessionStore.append({ projectKey: 'p', sessionId, subpath: 'subagents/a' }, [
      costState({ cost: 1, cacheRead: 1, output: 1 }),
    ]);
    await tracked.store.load({ projectKey: 'p', sessionId });
    await tracked.store.load({ projectKey: 'p', sessionId, subpath: 'subagents/a' });
    // a reload after the process has run holds newer totals than the ones it counts from
    await sessionStore.append({ projectKey: 'p', sessionId }, [
      costState({ cost: 611_499, cacheRead: 1_052_970, output: 27_933 }),
    ]);
    await tracked.store.load({ projectKey: 'p', sessionId });
    const [{ reported }] = incident.slice(1) as [Step];
    await tracked.record(resultOf(reported), { id: sessionId, accountId });
    expect(await recordedCosts(sessionId)).toEqual([7_816]);
  });

  // High tier (money). Bug caught: a second result of the same process, whose total is cumulative
  // over the process, recorded against the totals the process started with, so it repeats the
  // first result's share (a message pushed in a turn's last moments is run as a turn of its own).
  test('record each later result against the one before it', async () => {
    const { trackUsage } = await import('../modules/claude/usage');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const sessionId = await newSession();
    const tracked = trackUsage(sessionStore);
    await sessionStore.append({ projectKey: 'p', sessionId }, [
      costState({ cost: 603_683, cacheRead: 995_988, output: 27_804 }),
    ]);
    await tracked.store.load({ projectKey: 'p', sessionId });
    const session = { id: sessionId, accountId };
    await tracked.record(
      resultOf({ cost: 611_499, cacheRead: 1_052_970, output: 27_933 }),
      session,
    );
    // a result naming no model advances no family
    await tracked.record(
      { ...resultOf({ cost: 0, cacheRead: 0, output: 0 }), modelUsage: {} },
      session,
    );
    await tracked.record(
      resultOf({ cost: 619_492, cacheRead: 1_110_158, output: 28_074 }),
      session,
    );
    expect(await recordedCosts(sessionId)).toEqual([7_816, 7_993]);
  });

  // High tier (money). Bug caught: two results handed to record before the first is written both
  // counting from the same baseline, so the second repeats the first's share.
  test('record overlapping calls one after another', async () => {
    const { trackUsage } = await import('../modules/claude/usage');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const sessionId = await newSession();
    const tracked = trackUsage(sessionStore);
    await sessionStore.append({ projectKey: 'p', sessionId }, [
      costState({ cost: 603_683, cacheRead: 995_988, output: 27_804 }),
    ]);
    await tracked.store.load({ projectKey: 'p', sessionId });
    const session = { id: sessionId, accountId };
    await Promise.all([
      tracked.record(resultOf({ cost: 611_499, cacheRead: 1_052_970, output: 27_933 }), session),
      tracked.record(resultOf({ cost: 619_492, cacheRead: 1_110_158, output: 28_074 }), session),
    ]);
    expect(await recordedCosts(sessionId)).toEqual([7_816, 7_993]);
  });
});
