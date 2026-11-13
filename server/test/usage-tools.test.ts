import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { startHarness } from './harness';
import type { Harness } from './harness';
import type { UsageRangeName } from '../../shared/validation/UsageStats';
import { hubRun, newSession, spend, sql, toolCall, newWorld as worldOf } from './usageWorld';
import type { Call, World } from './usageWorld';

/*
 * The tool-call table and the Usage page's Tools tab: the capture that fills toolCalls from a
 * session's stored transcript (modules/usageStats/toolCapture.ts) and its backfill, the Tools tab's
 * figures (modules/usageStats/tools.ts, shared/validation/UsageTools.ts) and Efficiency's time in
 * tools (efficiency.ts). Through the modules at a fixed time, then the endpoint through the real
 * HTTP layer. The classifier is tested on its own (tool-class.test.ts); the capture at a run's end,
 * and one that fails, with the runs table (runs.test.ts).
 *
 * High tier (data integrity, and figures the owner judges his agents and projects by): a call
 * captured twice, with another label or time than the session view shows, or on the wrong run, and
 * a figure counted on the wrong account, range or user, read as true. Past the usual eight on
 * purpose: this file covers five units (the capture, the backfill, the union of intervals, the
 * Tools tab's figures and Efficiency's split), and every case is one edge the work order named.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

// A Wednesday.
const NOW = new Date('2026-11-11T16:00:00.000Z');
const at = (iso: string): Date => new Date(iso);
const after = (date: Date, ms: number): Date => new Date(date.getTime() + ms);

const newWorld = async (): Promise<World> => worldOf(h);

const boundsOf = async (world: World, range: UsageRangeName, accountId = world.accountId) => {
  const { resolveRange } = await import('../modules/usageStats/range');
  return resolveRange(accountId, range, 'UTC', NOW);
};

const tools = async (world: World, range: UsageRangeName = 'all', accountId = world.accountId) => {
  const { usageTools } = await import('../modules/usageStats/tools');
  return usageTools(world.userId, await boundsOf(world, range, accountId));
};

const efficiency = async (world: World, range: UsageRangeName = 'all') => {
  const { usageEfficiency } = await import('../modules/usageStats/efficiency');
  return usageEfficiency(world.userId, await boundsOf(world, range), 'agent');
};

// A finished run of the session from `start`, `wallMs` long, with one result of that wall time
// (and API time `apiMs`) and these calls, each `at` an offset in ms from the start. Its runId.
const runWith = async (
  world: World,
  sessionId: string,
  start: Date,
  calls: Array<Omit<Call, 'at'> & { offset: number }>,
  { wallMs = 10 * MINUTE, apiMs = 0 }: { wallMs?: number; apiMs?: number } = {},
): Promise<string> => {
  const runId = await hubRun(world, sessionId, {
    startedAt: start,
    endedAt: after(start, wallMs),
    outcome: 'finished',
  });
  await spend(world, sessionId, after(start, wallMs), { input: 1, ms: wallMs, apiMs });
  for (const { offset, ...call } of calls) {
    await toolCall(sessionId, runId, { ...call, at: after(start, offset) });
  }
  return runId;
};

describe('time in tools', () => {
  /*
   * Bug caught, one per case: calls side by side added up (time in tools past the run's wall
   * time), a nested call counted on top of the one around it, a zero-length call or two calls that
   * touch counted wrong, a run with no calls making the figure null or NaN, a call whose result
   * came after its run ended carrying the run's time in tools past its wall time; and Efficiency's
   * In tools disagreeing with the Tools tab's tile. Spans are [start, end) in seconds from the run's
   * start, which lasts 600; callMs is the plain sum.
   */
  const cases: Array<{ name: string; spans: Array<[number, number]>; union: number; sum: number }> =
    [
      { name: 'no calls', spans: [], union: 0, sum: 0 },
      {
        name: 'disjoint',
        spans: [
          [0, 10],
          [20, 30],
        ],
        union: 20,
        sum: 20,
      },
      {
        name: 'overlapping',
        spans: [
          [0, 10],
          [5, 15],
        ],
        union: 15,
        sum: 20,
      },
      {
        name: 'nested',
        spans: [
          [0, 30],
          [5, 10],
          [12, 20],
        ],
        union: 30,
        sum: 43,
      },
      {
        name: 'touching',
        spans: [
          [0, 10],
          [10, 20],
        ],
        union: 20,
        sum: 20,
      },
      {
        name: 'zero length',
        spans: [
          [0, 0],
          [5, 5],
          [5, 10],
        ],
        union: 5,
        sum: 5,
      },
      {
        name: "past the run's end",
        spans: [
          [580, 590],
          [595, 700],
        ],
        union: 15,
        sum: 115,
      },
    ];
  for (const c of cases) {
    test(`a run's calls: ${c.name}`, async () => {
      const world = await newWorld();
      const session = await newSession(world, null);
      await runWith(
        world,
        session,
        at('2026-11-11T09:00:00.000Z'),
        c.spans.map(([from, to]) => ({ offset: from * SECOND, ms: (to - from) * SECOND })),
      );
      const answer = await tools(world);
      expect([answer.tiles.toolMs.value, answer.tiles.callMs]).toEqual([
        c.union * SECOND,
        c.sum * SECOND,
      ]);
      expect((await efficiency(world)).time.toolSecs).toBe(c.union);
    });
  }

  /*
   * Bug caught: Other waiting going below zero when tool time passes wall time less API time (the
   * page would draw a negative bar), or not being the remainder when there is one.
   */
  test('other waiting is the remainder, never below zero', async () => {
    const world = await newWorld();
    const agent = await h.newAgent(world.userId, { name: 'coder' });
    const tight = await h.newAgent(world.userId, { name: 'tight' });
    await runWith(
      world,
      await newSession(world, agent),
      at('2026-11-11T09:00:00.000Z'),
      [{ offset: 0, ms: SECOND }],
      { wallMs: 10 * SECOND, apiMs: 6 * SECOND },
    );
    await runWith(
      world,
      await newSession(world, tight),
      at('2026-11-11T10:00:00.000Z'),
      [{ offset: 0, ms: 8 * SECOND }],
      { wallMs: 10 * SECOND, apiMs: 6 * SECOND },
    );
    const rows = new Map((await efficiency(world)).rows.map((row) => [row.name, row]));
    expect([rows.get('coder')?.toolSecs, rows.get('coder')?.otherWaitSecs]).toEqual([1, 3]);
    expect([rows.get('tight')?.toolSecs, rows.get('tight')?.otherWaitSecs]).toEqual([8, 0]);
  });
});

describe('the Tools tab', () => {
  /*
   * Bug caught: a spread of one call or of an even count read off by one rank (the median of four
   * taken as the 3rd, or averaged); the tile picking a tool with fewer than 5 calls as the slowest.
   */
  test.each([
    { name: 'one call', ms: [7], spread: { avg: 7, median: 7, p95: 7 }, slowest: null },
    {
      name: 'an even count',
      ms: [40, 10, 30, 20, 50, 60],
      spread: { avg: 35, median: 30, p95: 60 },
      slowest: { name: 'Read', p95Ms: 60, calls: 6 },
    },
  ])('a tool spread over $name', async ({ ms, spread, slowest }) => {
    const world = await newWorld();
    const session = await newSession(world, null);
    await runWith(
      world,
      session,
      at('2026-11-11T09:00:00.000Z'),
      ms.map((value, i) => ({ name: 'Read', offset: i * MINUTE, ms: value })),
    );
    const answer = await tools(world);
    expect(answer.tools.map((row) => [row.name, row.calls, row.ms])).toEqual([
      ['Read', ms.length, spread],
    ]);
    expect(answer.tiles.slowest).toEqual(slowest);
  });

  /*
   * Bug caught: a project with calls but no test run given a row; a test run's project, failure
   * rate, share of the project's tool time, bucket, command key or slowest list wrong; a command
   * that only mentions tests counted as one.
   */
  test('tests by project', async () => {
    const world = await newWorld();
    const hub = await h.newProject(world.userId, 'hub');
    const quiet = await h.newProject(world.userId, 'quiet');
    const agent = await h.newAgent(world.userId, { name: 'executor' });
    const inProject = async (projectId: number): Promise<string> => {
      const id = await newSession(world, agent);
      await sql(`UPDATE "sessions" SET "projectId" = $1 WHERE "id" = $2`, [projectId, id]);
      return id;
    };
    const suite = 'docker compose exec -T server bun run test';
    await runWith(world, await inProject(hub), at('2026-11-10T09:00:00.000Z'), [
      { offset: 0, label: `${suite} server/test/a.test.ts`, ms: 20 * SECOND },
      { offset: MINUTE, label: suite, ms: 60 * SECOND, isError: true },
      { offset: 3 * MINUTE, label: 'cat server/test/a.test.ts', ms: 20 * SECOND },
    ]);
    await runWith(world, await inProject(hub), at('2026-11-11T09:00:00.000Z'), [
      { offset: 0, label: `${suite} server/test/b.test.ts`, ms: 40 * SECOND },
    ]);
    await runWith(world, await inProject(quiet), at('2026-11-11T10:00:00.000Z'), [
      { offset: 0, label: 'git status', ms: SECOND },
    ]);
    const answer = await tools(world, 'week');
    expect(answer.tests.map((row) => row.name)).toEqual(['hub']);
    const [row] = answer.tests;
    expect(row).toMatchObject({
      projectId: hub,
      runs: 3,
      totalMs: 120 * SECOND,
      ms: { avg: 40 * SECOND, median: 40 * SECOND, p95: 60 * SECOND },
      slowestMs: 60 * SECOND,
      failureRate: 1 / 3,
      share: 120 / 140,
      commands: [{ key: suite, runs: 3, medianMs: 40 * SECOND, slowestMs: 60 * SECOND }],
    });
    // the week's buckets are local days; the run of the 10th and the one of the 11th
    const days = answer.buckets.map((bucket) => bucket.from.slice(0, 10));
    expect(row?.perBucket[days.indexOf('2026-11-10')]).toBe(80 * SECOND);
    expect(row?.perBucket[days.indexOf('2026-11-11')]).toBe(40 * SECOND);
    expect(row?.perBucket.reduce((a, b) => a + b, 0)).toBe(120 * SECOND);
    // newest first, each with the agent and where it ran
    expect(row?.slowest.map((run) => [run.ms, run.isError, run.agent?.name])).toEqual([
      [40 * SECOND, false, 'executor'],
      [60 * SECOND, true, 'executor'],
      [20 * SECOND, false, 'executor'],
    ]);
    expect(row?.slowest[0]?.place.sessionId).toBe(row?.slowest[0]?.sessionId);
  });

  /*
   * Bug caught: a call counted in the range its own start falls in rather than its run's; a call in
   * no run counted at all; the range before not compared.
   */
  test('a call counts in the range its run started in', async () => {
    const world = await newWorld();
    const session = await newSession(world, null);
    // started before today's midnight, its call after it: yesterday's
    await runWith(world, session, at('2026-11-10T23:59:00.000Z'), [{ offset: 2 * MINUTE, ms: 5 }]);
    await runWith(world, session, at('2026-11-11T00:30:00.000Z'), [{ offset: MINUTE, ms: 7 }]);
    await toolCall(session, null, { at: at('2026-11-11T02:00:00.000Z'), ms: 11 });
    const today = await tools(world, 'today');
    expect([today.tiles.calls, today.tiles.callMs]).toEqual([{ value: 1, previous: 0 }, 7]);
    const all = await tools(world, 'all');
    expect([all.tiles.calls.value, all.tiles.callMs]).toEqual([2, 12]);
  });

  /*
   * Bug caught: one account's calls counted on the other, a run with no usage row (one that failed
   * before its first result) placed on no account rather than its session's, or another user's
   * runs counted for this user.
   */
  test('each account counts its own runs, and no other user’s', async () => {
    const world = await newWorld();
    const second = await h.newAccount(world.userId);
    const stranger = await newWorld();
    const onFirst = await newSession(world, null);
    const onSecond = await newSession({ ...world, accountId: second }, null);
    await runWith(world, onFirst, at('2026-11-11T09:00:00.000Z'), [{ offset: 0, ms: 100 }]);
    await runWith({ ...world, accountId: second }, onSecond, at('2026-11-11T09:00:00.000Z'), [
      { offset: 0, ms: 200 },
      { offset: SECOND, ms: 300 },
    ]);
    // no usage row: the session's account
    const bare = await hubRun(world, onSecond, {
      startedAt: at('2026-11-11T11:00:00.000Z'),
      outcome: 'failed',
    });
    await toolCall(onSecond, bare, { at: at('2026-11-11T11:00:00.000Z'), ms: 400 });
    const strangers = await newSession(stranger, null);
    await runWith(stranger, strangers, at('2026-11-11T09:00:00.000Z'), [{ offset: 0, ms: 999 }]);
    expect((await tools(world, 'all')).tiles.callMs).toBe(100);
    expect((await tools(world, 'all', second)).tiles.callMs).toBe(900);
    // another user's account matches no run, whatever the caller passes
    expect((await tools(world, 'all', stranger.accountId)).tiles.calls.value).toBe(0);
  });

  /*
   * Bug caught: per-tool, per-agent or per-command figures that do not add up to the whole they
   * split; a Bash group's slowest label or latest list wrong; the hub flag wrong; Time in tools
   * apart from Efficiency's In tools for the same range and account.
   */
  test('every split adds up to the tiles', async () => {
    const world = await newWorld();
    const coder = await h.newAgent(world.userId, { name: 'coder' });
    const tester = await h.newAgent(world.userId, { name: 'tester' });
    const start = at('2026-11-11T09:00:00.000Z');
    await runWith(world, await newSession(world, coder), start, [
      { offset: 0, label: 'git status', ms: 300 },
      { offset: 0, name: 'Read', label: 'Read a.ts', ms: 500 },
      { offset: SECOND, label: 'git status --short', ms: 900, isError: true },
      { offset: 2 * SECOND, name: 'mcp__hub__dispatch_agent', label: 'dispatch_agent', ms: 4000 },
    ]);
    await runWith(world, await newSession(world, tester), after(start, HOUR), [
      { offset: 0, label: 'bun test a.ts', ms: 2000 },
      { offset: 0, name: 'Read', label: 'Read b.ts', ms: 100 },
    ]);
    const answer = await tools(world);
    const sum = (values: Array<number>): number => values.reduce((a, b) => a + b, 0);
    expect(sum(answer.tools.map((row) => row.totalMs))).toBe(answer.tiles.callMs);
    expect(sum(answer.tools.map((row) => row.share ?? 0))).toBeCloseTo(1, 10);
    for (const row of answer.tools) {
      expect(sum(row.perAgent.map((a) => a.totalMs))).toBe(row.totalMs);
    }
    expect(answer.tools.map((row) => [row.name, row.hub, row.calls])).toEqual([
      ['mcp__hub__dispatch_agent', true, 1],
      ['Bash', false, 3],
      ['Read', false, 2],
    ]);
    expect(answer.bash.map((row) => [row.group, row.calls, row.slowestLabel])).toEqual([
      ['bun test', 1, 'bun test a.ts'],
      ['git status', 2, 'git status --short'],
    ]);
    expect(answer.bash[1]?.latest.map((call) => call.label)).toEqual([
      'git status --short',
      'git status',
    ]);
    expect(answer.tiles.errorRate.value).toBe(1 / 6);
    // time in tools: the first run's calls overlap (0 to 0.5 s, then 1 to 1.9 s, 2 to 6 s)
    expect(answer.tiles.toolMs.value).toBe(500 + 900 + 4000 + 2000);
    expect((await efficiency(world)).time.toolSecs * 1000).toBe(answer.tiles.toolMs.value);
  });
});

describe('the capture', () => {
  const T = at('2026-11-09T09:00:00.000Z');
  const iso = (ms: number): string => after(T, ms).toISOString();
  const long = `bun test ${'server/test/'.repeat(12)}x.test.ts`;

  // A session's stored transcript as the SDK mirrors it: a Bash test run that failed, two calls of
  // one message side by side, a command longer than a label, a call still waiting for its result,
  // and a call an hour before the session's run.
  const entries = (): Array<SessionStoreEntry> => {
    const use = (ms: number, blocks: Array<Record<string, unknown>>): SessionStoreEntry => ({
      type: 'assistant',
      uuid: crypto.randomUUID(),
      timestamp: iso(ms),
      cwd: '/work',
      message: { role: 'assistant', content: blocks },
    });
    const result = (ms: number, id: string, isError = false): SessionStoreEntry => ({
      type: 'user',
      uuid: crypto.randomUUID(),
      timestamp: iso(ms),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content: 'out', is_error: isError }],
      },
    });
    const call = (id: string, name: string, input: Record<string, unknown>) => ({
      type: 'tool_use',
      id,
      name,
      input,
    });
    return [
      use(-HOUR, [call('t0', 'Bash', { command: 'ls' })]),
      result(-HOUR + 50, 't0'),
      use(10 * SECOND, [
        call('t1', 'Bash', {
          command: 'docker compose exec -T server bun run test a.ts\necho done',
        }),
      ]),
      result(70 * SECOND, 't1', true),
      use(80 * SECOND, [
        call('t2', 'Read', { file_path: '/work/server/a.ts' }),
        call('t3', 'Grep', { pattern: 'toolCalls' }),
      ]),
      result(81 * SECOND, 't2'),
      result(85 * SECOND, 't3'),
      use(90 * SECOND, [call('t4', 'Bash', { command: long })]),
      result(95 * SECOND, 't4'),
      use(100 * SECOND, [call('t5', 'Bash', { command: 'sleep 1000' })]),
    ];
  };

  const stored = async (world: World): Promise<{ session: string; runId: string }> => {
    const session = await newSession(world, null);
    const runId = await hubRun(world, session, {
      startedAt: T,
      endedAt: after(T, 2 * MINUTE),
      outcome: 'finished',
    });
    const { sessionStore } = await import('../modules/claude/sessionStore');
    await sessionStore.append({ projectKey: 'unused', sessionId: session }, entries());
    return { session, runId };
  };

  const rowsOf = async (session: string) =>
    sql(
      `SELECT "toolUseId", "runId", "name", "label", "startedAt", "durationMs", "isError",
              "bashGroup", "testKey"
         FROM "toolCalls" WHERE "sessionId" = $1 ORDER BY "toolUseId"`,
      [session],
    );

  /*
   * Bug caught: a captured call whose label or duration differs from what the session view shows
   * for it (the two read the transcript separately); a call with no result stored; a call
   * classified from anything but its label; a call in the run not placed on it, or one outside
   * every run placed on one.
   */
  test('writes each answered call as the session view shows it, on its run', async () => {
    const world = await newWorld();
    const { session, runId } = await stored(world);
    const { captureToolCalls } = await import('../modules/usageStats/toolCapture');
    expect(await captureToolCalls(session)).toBe(5);
    const { findTranscript } = await import('../modules/sessions/transcript');
    const view = (await findTranscript(world.userId, session, {})).messages;
    const shown = new Map<string, { label?: string; startedAt?: string; durationMs?: number }>();
    for (const entry of view) {
      if (entry.type === 'toolUse') {
        shown.set(entry.id, {
          ...shown.get(entry.id),
          label: entry.label,
          startedAt: entry.startedAt,
        });
      } else if (entry.type === 'toolResult') {
        shown.set(entry.id, { ...shown.get(entry.id), durationMs: entry.durationMs });
      }
    }
    const rows = await rowsOf(session);
    expect(rows.map((row) => row['toolUseId'])).toEqual(['t0', 't1', 't2', 't3', 't4']);
    for (const row of rows) {
      const seen = shown.get(String(row['toolUseId']));
      expect([row['label'], (row['startedAt'] as Date).toISOString(), row['durationMs']]).toEqual([
        seen?.label,
        seen?.startedAt,
        seen?.durationMs,
      ]);
    }
    expect(
      rows.map((row) => [row['toolUseId'], row['runId'], row['isError'], row['testKey']]),
    ).toEqual([
      ['t0', null, false, null],
      ['t1', runId, true, 'docker compose exec -T server bun run test'],
      ['t2', runId, false, null],
      ['t3', runId, false, null],
      ['t4', runId, false, 'bun test'],
    ]);
    expect(rows.map((row) => row['label'])).toEqual([
      'ls',
      'docker compose exec -T server bun run test a.ts',
      'Read server/a.ts',
      'Grep toolCalls',
      long.slice(0, 120),
    ]);
  });

  /*
   * Bug caught: a second capture (the next run's, or the backfill after the live capture) writing
   * a call again or changing one; the backfill skipping a session with no calls yet, reading one it
   * already filled, or --all not taking the calls a failed capture missed.
   */
  test('a capture and the backfill only ever add', async () => {
    const world = await newWorld();
    const { session } = await stored(world);
    const { backfillToolCalls, captureToolCalls } =
      await import('../modules/usageStats/toolCapture');
    expect(await captureToolCalls(session)).toBe(5);
    const first = await rowsOf(session);
    expect(await captureToolCalls(session)).toBe(0);
    expect(await rowsOf(session)).toEqual(first);
    // the backfill: a session with none yet is filled; a filled one is passed over unless --all,
    // which adds only what is missing
    const other = (await stored(world)).session;
    await sql(`DELETE FROM "toolCalls" WHERE "sessionId" = $1 AND "toolUseId" = 't3'`, [session]);
    await backfillToolCalls();
    expect((await rowsOf(other)).length).toBe(5);
    expect((await rowsOf(session)).length).toBe(4);
    await backfillToolCalls({ all: true });
    expect(await rowsOf(session)).toEqual(first);
  });
});

describe('a NUL in a stored message', () => {
  const T = at('2026-11-09T09:00:00.000Z');
  const NUL = String.fromCharCode(0);

  // One call (Bash t1, answered) with the given command and result text, stored as the SDK mirrors
  // it, plus the optional extra assistant blocks; read back through the session view and the capture.
  const readBack = async (
    command: string,
    output: string,
    extra: Array<Record<string, unknown>> = [],
    before: Array<SessionStoreEntry> = [],
  ) => {
    const world = await newWorld();
    const session = await newSession(world, null);
    await hubRun(world, session, {
      startedAt: T,
      endedAt: after(T, MINUTE),
      outcome: 'finished',
    });
    const entry = (type: string, ms: number, content: Array<Record<string, unknown>>) => ({
      type,
      uuid: crypto.randomUUID(),
      timestamp: after(T, ms).toISOString(),
      message: { role: type, content },
    });
    const { sessionStore } = await import('../modules/claude/sessionStore');
    await sessionStore.append({ projectKey: 'unused', sessionId: session }, [
      ...before,
      entry('assistant', 1000, [
        ...extra,
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command } },
      ]),
      entry('user', 2000, [{ type: 'tool_result', tool_use_id: 't1', content: output }]),
    ] as Array<SessionStoreEntry>);
    const { captureToolCalls } = await import('../modules/usageStats/toolCapture');
    const captured = await captureToolCalls(session);
    const { findTranscript } = await import('../modules/sessions/transcript');
    const { messages } = await findTranscript(world.userId, session, {});
    const labels = await sql(`SELECT "label" FROM "toolCalls" WHERE "sessionId" = $1`, [session]);
    return { captured, messages, labels: labels.map((row) => row['label']) };
  };

  const outputs = (messages: Array<{ type: string }>): Array<unknown> =>
    messages.flatMap((m) => (m.type === 'toolResult' ? [(m as { output?: unknown }).output] : []));

  /*
   * Bug caught: a tool that printed a NUL made the session's transcript and its tool-call capture
   * fail with "unsupported Unicode escape sequence" (4 of 554 real sessions).
   */
  test('a tool result holding a NUL loads with the NUL gone', async () => {
    const { captured, messages } = await readBack('cat bin', `ab${NUL}cd${NUL}${NUL}e`);
    expect(captured).toBe(1);
    expect(outputs(messages)).toEqual(['abcde']);
  });

  // Bug caught: the same failure through a call's command, which the label and the capture read.
  test('a command holding a NUL gives its label and its captured row', async () => {
    const { captured, labels } = await readBack(`echo a${NUL}b`, 'ok');
    expect(captured).toBe(1);
    expect(labels).toEqual(['echo ab']);
  });

  // Bug caught: the NUL cleanup eating the text backslash-u0000, or a backslash pair before a NUL.
  test('a literal backslash-u0000 stays as written, and a NUL after a backslash goes', async () => {
    const literal = `path\\u0000 and \\${NUL}x`;
    const { messages } = await readBack('ls', literal);
    expect(outputs(messages)).toEqual(['path\\u0000 and \\x']);
  });

  // Bug caught: the same failure through a thinking block.
  test('a NUL in a thinking block loads', async () => {
    const { messages } = await readBack('ls', 'ok', [
      { type: 'thinking', thinking: `plan${NUL} it`, signature: 's' },
    ]);
    expect(messages.filter((m) => m.type === 'thinking')).toMatchObject([{ text: 'plan it' }]);
  });

  // Bug caught: one bad message failing the whole session; the good ones must load unchanged.
  test('one bad message among good ones leaves the good ones unchanged', async () => {
    const good = (text: string, ms: number): SessionStoreEntry =>
      ({
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: after(T, ms).toISOString(),
        message: { role: 'user', content: text },
      }) as SessionStoreEntry;
    const { messages } = await readBack(
      'ls',
      `x${NUL}y`,
      [],
      [good('first', 1), good('second', 2)],
    );
    expect(messages.filter((m) => m.type === 'message')).toMatchObject([
      { text: 'first' },
      { text: 'second' },
    ]);
    expect(outputs(messages)).toEqual(['xy']);
  });
});

describe('the endpoint', () => {
  const path = (query: Record<string, string>): string =>
    `/api/v1/usage/tabs/tools?${new URLSearchParams({ range: 'all', tz: 'UTC', ...query }).toString()}`;

  /*
   * Medium tier. Bug caught: the route not reached or not counting the default account when the
   * read names none, a bad range answered with anything but a 400 on its field, or another user's
   * account readable (and told apart from a missing one).
   */
  test('the default account, a bad range and another user’s account', async () => {
    const mine = await newWorld();
    const stranger = await newWorld();
    const session = await newSession(mine, null);
    const start = new Date(Date.now() - MINUTE);
    const runId = await hubRun(mine, session, { startedAt: start, outcome: 'finished' });
    await toolCall(session, runId, { at: start, ms: 42 });
    const ok = await h.api(mine.userId, 'GET', path({}));
    expect([ok.status, ok.json.tiles.callMs]).toEqual([200, 42]);
    const refused = await h.api(mine.userId, 'GET', path({ range: 'year' }));
    expect([refused.status, refused.json.issues?.[0]?.path]).toEqual([400, 'range']);
    const foreign = await h.api(
      mine.userId,
      'GET',
      path({ accountId: String(stranger.accountId) }),
    );
    const [maxId] = await sql(`SELECT max("id") AS "id" FROM "accounts"`, []);
    const absent = await h.api(
      mine.userId,
      'GET',
      path({ accountId: String(Number(maxId?.['id']) + 1000) }),
    );
    expect([foreign.status, absent.status]).toEqual([404, 404]);
    expect(foreign.json).toEqual(absent.json);
  });
});
