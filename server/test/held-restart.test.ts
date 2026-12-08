import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { Turn, TurnResult } from '../modules/claude/execute';
import type { StartTurn } from '../modules/sessions/turns';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The messages held for paused sessions across a hub restart (modules/sessions/heldStore.ts,
 * heldRestore.ts), over the real turns, pause and database modules with a stand-in for the agent
 * runner. A restart is simulated the way main.ts rebuilds the hub's state: the in-memory holds are
 * emptied, then restorePauses, restoreAllPauses and restoreHeld read the database. High tier (data
 * integrity: a message the owner was told was sent must arrive once, in order, after a restart).
 * Run with the compose stack up: see harness.ts.
 */

let db: ScratchDatabase;
let turns: typeof import('../modules/sessions/turns');
let holdState: typeof import('../modules/sessions/holdState');
let allHold: typeof import('../modules/sessions/allHold');
let heldStore: typeof import('../modules/sessions/heldStore');
let heldRestore: typeof import('../modules/sessions/heldRestore');
let runLog: typeof import('../modules/sessions/runLog');
let pauseAllModule: typeof import('../modules/sessions/pauseAll');
let pauseModule: typeof import('../modules/sessions/pause');
let Session: typeof import('../database/models/Session').default;
let sequelize: typeof import('../database/models').sequelize;
let userId: number;
let accountId: number;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  userId = (await User.create({ email: 'hr@test.local', password: 'unused', name: 'H' })).id;
  accountId = (await Account.create({ userId, name: 'Claude', weeklyReset: new Date() })).id;
  ({ default: Session } = await import('../database/models/Session'));
  ({ sequelize } = await import('../database/models'));
  turns = await import('../modules/sessions/turns');
  holdState = await import('../modules/sessions/holdState');
  allHold = await import('../modules/sessions/allHold');
  heldStore = await import('../modules/sessions/heldStore');
  heldRestore = await import('../modules/sessions/heldRestore');
  runLog = await import('../modules/sessions/runLog');
  pauseAllModule = await import('../modules/sessions/pauseAll');
  pauseModule = await import('../modules/sessions/pause');
});

afterAll(async () => {
  await db.stop();
});

const newSession = async (): Promise<string> => {
  const id = crypto.randomUUID();
  await Session.create({ id, accountId, userId });
  return id;
};

const result = (overrides: Partial<TurnResult> = {}): TurnResult => ({
  blocks: [],
  resultUuid: crypto.randomUUID(),
  isError: false,
  cancelled: false,
  terminalReason: null,
  turnUsd: 0,
  totalUsd: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  durationMs: 0,
  contextUsed: null,
  contextMax: 200_000,
  undelivered: [],
  systemPrompt: [],
  contextNudgeTokens: 0,
  contextNudged: false,
  stalled: false,
  failure: null,
  ...overrides,
});

// A turn that ends cancelled, with nothing undelivered, when it is cancelled.
const fakeTurn = (): Turn => {
  const { promise, resolve } = Promise.withResolvers<TurnResult>();
  return {
    send: () => null,
    cancel: () => {
      resolve(result({ cancelled: true }));
    },
    done: promise,
  };
};

// A starter that records the first message and carried ids of each turn it starts.
const recorder = (): {
  start: StartTurn;
  prompts: Array<unknown>;
  carried: Array<Array<string>>;
} => {
  const prompts: Array<unknown> = [];
  const carried: Array<Array<string>> = [];
  return {
    prompts,
    carried,
    start: (prompt, _resume, carriedIds) => {
      prompts.push(prompt);
      carried.push(carriedIds);
      return fakeTurn();
    },
  };
};

const deliverTo = (sessionId: string, text: string, start: StartTurn, from?: string): void => {
  turns.deliver(
    { sessionId, userId, agentId: 1, ...(from === undefined ? {} : { from }) },
    text,
    start,
    true,
  );
};

// What a restart does (main.ts): the hub's memory is gone, then every stored hold and message is
// read back. Waits for the writes first, as the shutdown's drain does. The runs that restored
// holds start are recorded by `starts`, one recorder per session.
// `cutRuns` are the sessions whose runs the restart kills: the database's open run rows are closed
// as at start (reconcileRuns) and the stand-in turns end, so nothing of them survives in memory.
const restart = async (
  starts: Map<string, ReturnType<typeof recorder>>,
  cutRuns: Array<string> = [],
): Promise<void> => {
  expect(await heldStore.flushAll(2000)).toEqual([]);
  holdState.holding.clear();
  allHold.endAllHold(userId);
  if (cutRuns.length > 0) {
    await runLog.reconcileRuns();
    for (const sessionId of cutRuns) {
      const turn = turns.runningTurn(sessionId);
      turn?.cancel();
      await turn?.done;
    }
    await Bun.sleep(20);
    holdState.holding.clear();
  }
  heldRestore.setStarterProvider(async (_user, sessionId) => {
    const run = starts.get(sessionId);
    if (run === undefined) throw new Error(`no starter for ${sessionId}`);
    return Promise.resolve({ start: run.start, owner: { sessionId, userId, agentId: 1 } });
  });
  await pauseModule.restorePauses();
  await pauseAllModule.restoreAllPauses();
  await heldRestore.restoreHeld();
};

const storedCount = async (sessionId: string): Promise<number> =>
  Number(
    (
      (await sequelize.query(
        `SELECT count(*)::int AS "n" FROM "heldMessages" WHERE "sessionId" = :sessionId`,
        { replacements: { sessionId }, type: 'SELECT' },
      )) as Array<{ n: number }>
    )[0]?.n,
  );

const storedPaused = async (sessionId: string): Promise<boolean> =>
  (await Session.findByPk(sessionId, { attributes: ['paused'] }))?.paused === true;

describe('held messages across a restart', () => {
  // Bug caught: a file attached to a held message lost, a PDF not read back as its base64 bytes or
  // another kind not as its text (the model would get the wrong content after a restart), or its
  // links dropped.
  test('a held message keeps its files, a PDF as bytes and the rest as text', async () => {
    const sessionId = await newSession();
    const pdfId = crypto.randomUUID();
    const csvId = crypto.randomUUID();
    const pdfBytes = Buffer.from('%PDF-1.4 stand-in');
    const csvText = 'code,word\n7431,pelican\n';
    const insert = `INSERT INTO "sessionFiles"
         ("id", "sessionId", "userId", "name", "kind", "mime", "bytes", "pages", "text", "data")
       VALUES (:id, :sessionId, :userId, :name, :kind, :mime, :size, :pages, :text, :data)`;
    await sequelize.query(insert, {
      replacements: {
        id: pdfId,
        sessionId,
        userId,
        name: 'a.pdf',
        kind: 'pdf',
        mime: 'application/pdf',
        size: pdfBytes.length,
        pages: 1,
        text: null,
        data: pdfBytes,
      },
    });
    await sequelize.query(insert, {
      replacements: {
        id: csvId,
        sessionId,
        userId,
        name: 'b.csv',
        kind: 'text',
        mime: 'text/plain',
        size: csvText.length,
        pages: null,
        text: csvText,
        data: Buffer.from(csvText),
      },
    });
    await pauseModule.pauseSession(userId, sessionId, { by: 'owner' });
    const sender = await newSession();
    expect(holdState.holding.get(sessionId)).toBeDefined();
    const start = recorder().start;
    turns.deliver(
      { sessionId, userId, agentId: 1, from: sender },
      {
        text: 'read these',
        images: [],
        files: [
          { fileId: csvId, name: 'b.csv', kind: 'text', data: 'x', links: ['claim'] },
          { fileId: pdfId, name: 'a.pdf', kind: 'pdf', data: 'x', links: ['claim'] },
        ],
      },
      start,
      true,
    );
    const run = recorder();
    await restart(new Map([[sessionId, run]]));
    await pauseModule.resumeSession(userId, sessionId, 'owner');
    const [blocks] = run.prompts as Array<Array<unknown>>;
    expect(blocks?.[0]).toEqual({
      text: 'read these',
      images: [],
      files: [
        { fileId: csvId, name: 'b.csv', kind: 'text', data: csvText, links: ['claim'] },
        {
          fileId: pdfId,
          name: 'a.pdf',
          kind: 'pdf',
          data: pdfBytes.toString('base64'),
          links: ['claim'],
        },
      ],
    });
  });

  // Bug caught (#850, Chief: "after the restart when i hit resume all they all didnt resume"): a
  // restart dropped every held message, so Resume all freed sessions with nothing to start a run
  // with. Pause all with a session cut at its tool call (its carry-on message held), one the owner
  // paused with an owner message and a dispatcher message held, one an agent paused, and an idle one
  // that holds nothing; after the restart each is still paused with the same messages in the same
  // order, Resume all starts exactly one run for each session that held something, the agent's pause
  // stands, and a second restart delivers nothing again.
  test('Pause all, owner pause and agent pause keep their messages; Resume all starts each once', async () => {
    const cut = await newSession();
    const ownerPaused = await newSession();
    const agentPaused = await newSession();
    const idle = await newSession();
    const dispatcher = await newSession();
    const toolCalls = await import('../modules/sessions/toolCalls');
    const unused = recorder();
    // the session cut at its tool call by Pause all: its carry-on message is held ahead, then the
    // owner's later message behind it
    deliverTo(cut, 'working', unused.start);
    toolCalls.noteToolUse(cut, {
      id: 'call-1',
      name: 'Bash',
      label: 'sleep',
      startedAt: new Date().toISOString(),
    });
    await pauseAllModule.pauseAll(userId);
    toolCalls.noteToolResult(cut, 'call-1');
    await Bun.sleep(50);
    deliverTo(cut, 'owner later', unused.start);
    await pauseModule.pauseSession(userId, ownerPaused, { by: 'owner' });
    deliverTo(ownerPaused, 'owner one', unused.start);
    deliverTo(ownerPaused, 'dispatcher two', unused.start, dispatcher);
    deliverTo(ownerPaused, 'report three', unused.start, dispatcher);
    await pauseModule.pauseSession(userId, agentPaused, { by: 'agent', agentId: 1 });
    deliverTo(agentPaused, 'for the agent-paused one', unused.start);
    expect(turns.heldCount(cut)).toBe(2);

    const runs = new Map(
      [cut, ownerPaused, agentPaused, idle].map((id) => [id, recorder()] as const),
    );
    await restart(runs);

    expect(await storedPaused(ownerPaused)).toBe(true);
    expect(turns.isPaused(ownerPaused)).toBe(true);
    expect(turns.isPaused(agentPaused)).toBe(true);
    expect(allHold.pausedAll(userId)).toBe(true);
    expect([cut, ownerPaused, agentPaused].map((id) => turns.heldCount(id))).toEqual([2, 3, 1]);
    expect(turns.heldCount(idle)).toBe(0);

    await pauseAllModule.resumeAll(userId);
    expect(allHold.pausedAll(userId)).toBe(false);
    const cutRun = runs.get(cut)?.prompts ?? [];
    expect(cutRun).toHaveLength(1);
    const cutBlocks = cutRun[0] as Array<string>;
    expect(cutBlocks[0]).toContain('paused you');
    expect(cutBlocks[1]).toContain('has now resumed you');
    expect(cutBlocks.slice(2)).toEqual(['owner later']);
    expect(runs.get(ownerPaused)?.prompts).toEqual([
      ['owner one', 'dispatcher two', 'report three'],
    ]);
    expect(runs.get(ownerPaused)?.carried[0]).toHaveLength(3);
    // the agent's pause is not the owner's to lift with Resume all, and the idle session never ran
    expect(turns.isPaused(agentPaused)).toBe(true);
    expect(runs.get(agentPaused)?.prompts).toEqual([]);
    expect(runs.get(idle)?.prompts).toEqual([]);
    expect(await storedPaused(ownerPaused)).toBe(false);
    expect(await storedPaused(agentPaused)).toBe(true);
    const [stored] = (await sequelize.query(
      `SELECT "allPausedAt" FROM "users" WHERE "id" = :userId`,
      { replacements: { userId }, type: 'SELECT' },
    )) as Array<{ allPausedAt: Date | null }>;
    expect(stored?.allPausedAt).toBeNull();

    // delivered once: what was handed over is gone from the table, what is still held is not
    await heldStore.flushed(ownerPaused);
    await heldStore.flushed(cut);
    expect([await storedCount(cut), await storedCount(ownerPaused)]).toEqual([0, 0]);
    expect(await storedCount(agentPaused)).toBe(1);
    const again = new Map([[agentPaused, recorder()]]);
    await restart(again);
    expect(turns.heldCount(agentPaused)).toBe(1);
    expect(again.get(agentPaused)?.prompts).toEqual([]);
    await pauseModule.resumeSession(userId, agentPaused, 'agent');
    expect(again.get(agentPaused)?.prompts).toEqual(['for the agent-paused one']);
  });

  // Bug caught: a hub that died after a resume reached the database but before its messages were
  // handed over, which left them stored for a session nothing held (never delivered), or delivered
  // twice. They are handed over once, when the app is up.
  test('messages stored for a session nothing holds are handed over once at start', async () => {
    const sessionId = await newSession();
    await pauseModule.pauseSession(userId, sessionId, { by: 'owner' });
    deliverTo(sessionId, 'stuck one', recorder().start);
    deliverTo(sessionId, 'stuck two', recorder().start);
    // the resume's stored flags landed; the process died before the hand-over
    await sequelize.query(
      `UPDATE "sessions" SET "paused" = false, "ownerHold" = false WHERE "id" = :sessionId`,
      { replacements: { sessionId } },
    );
    const run = recorder();
    await restart(new Map([[sessionId, run]]));
    expect(turns.heldCount(sessionId)).toBe(2);
    await heldRestore.releaseOrphanedHeld();
    await heldRestore.releaseOrphanedHeld();
    expect(run.prompts).toEqual([['stuck one', 'stuck two']]);
    await heldStore.flushed(sessionId);
    expect(await storedCount(sessionId)).toBe(0);
  });

  // Bug caught: Resume all stopped by one session whose agent is gone (its starter cannot be
  // built), or that session's messages deleted. The others resume; its messages stay stored.
  test('Resume all skips a session that cannot start and keeps its stored messages', async () => {
    const broken = await newSession();
    const fine = await newSession();
    for (const sessionId of [broken, fine]) {
      await pauseModule.pauseSession(userId, sessionId, { by: 'owner' });
      deliverTo(sessionId, `held for ${sessionId}`, recorder().start);
    }
    const run = recorder();
    await restart(new Map([[fine, run]]));
    await pauseAllModule.resumeAll(userId);
    expect(run.prompts).toEqual([`held for ${fine}`]);
    await heldStore.flushed(fine);
    expect(await storedCount(fine)).toBe(0);
    expect(await storedCount(broken)).toBe(1);
    // the rows it left stored must not turn its next hold away (the new message once took position 1
    // again and hit the table's unique key, telling the sender it was held in memory only)
    await pauseModule.pauseSession(userId, broken, { by: 'owner' });
    deliverTo(broken, 'held again', recorder().start);
    deliverTo(broken, 'held once more', recorder().start);
    await heldStore.flushed(broken);
    expect(await storedCount(broken)).toBe(3);
  });

  // Bug caught (found in review of #850): Resume all after a restart handed the sessions over in
  // UUID order, not the order each was first held, so the owner's pauses were resumed in a shuffled
  // order. The ids are chosen so that their sort order is the reverse of the order they were held.
  test('after a restart Resume all hands sessions over in the order each was first held', async () => {
    const [low, middle, high] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ].sort();
    const heldOrder = [high, low, middle] as Array<string>;
    for (const id of heldOrder) await Session.create({ id, accountId, userId });
    // Pause all, not a pause per session: a session's own pause makes its hold at restore in the
    // order the database lists the sessions, while one the owner-wide hold covers gets its hold from
    // the stored messages, which is the order under test
    for (const id of heldOrder) deliverTo(id, 'working', recorder().start);
    await pauseAllModule.pauseAll(userId);
    for (const id of heldOrder) {
      deliverTo(id, `held for ${id}`, recorder().start);
      await heldStore.flushed(id);
    }
    const startedOrder: Array<string> = [];
    const runs = new Map(
      heldOrder.map((id) => {
        const run = recorder();
        return [
          id,
          {
            ...run,
            start: ((...args: Parameters<StartTurn>) => {
              startedOrder.push(id);
              return run.start(...args);
            }) as StartTurn,
          },
        ] as const;
      }),
    );
    await restart(runs);
    await pauseAllModule.resumeAll(userId);
    expect(startedOrder).toEqual(heldOrder);
  });

  // Bug caught (found in review of #850): a write that failed twice for a message nobody waited on
  // (a hub nudge) was kept and then made the next, unrelated sender's flushed() reject, telling it
  // its message was held in memory only when it was stored. A later hold must be reported as stored.
  test('a held write that failed earlier does not fail a later sender', async () => {
    const sessionId = await newSession();
    await pauseModule.pauseSession(userId, sessionId, { by: 'owner' });
    const realQuery = sequelize.query.bind(sequelize) as (...args: Array<unknown>) => unknown;
    let failing = true;
    const spy = spyOn(sequelize, 'query').mockImplementation(((...args: Array<unknown>) => {
      const [sql] = args;
      if (failing && typeof sql === 'string' && sql.includes('INSERT INTO "heldMessages"')) {
        return Promise.reject(new Error('the database refused the insert'));
      }
      return realQuery(...args);
    }) as never);
    try {
      deliverTo(sessionId, 'nudge nobody waits for', recorder().start);
      expect(await heldStore.flushAll(2000)).toEqual([]);
      failing = false;
      deliverTo(sessionId, 'a later message', recorder().start);
      await heldStore.flushed(sessionId);
    } finally {
      spy.mockRestore();
    }
    expect(await storedCount(sessionId)).toBe(1);
  });

  // Bug caught (found in review of #850): an insert that committed but whose answer was lost was tried
  // again, hit the primary key and was reported as "could not be stored" for a message that is stored.
  test('an insert that committed but lost its answer is not reported as a failed store', async () => {
    const sessionId = await newSession();
    await pauseModule.pauseSession(userId, sessionId, { by: 'owner' });
    const realQuery = sequelize.query.bind(sequelize) as (
      ...args: Array<unknown>
    ) => Promise<unknown>;
    let answerLost = false;
    const spy = spyOn(sequelize, 'query').mockImplementation((async (...args: Array<unknown>) => {
      const [sql] = args;
      const outcome = await realQuery(...args);
      if (!answerLost && typeof sql === 'string' && sql.includes('INSERT INTO "heldMessages"')) {
        answerLost = true;
        throw new Error('the connection dropped after the commit');
      }
      return outcome;
    }) as never);
    try {
      deliverTo(sessionId, 'stored once', recorder().start);
      await heldStore.flushed(sessionId);
    } finally {
      spy.mockRestore();
    }
    expect(answerLost).toBe(true);
    expect(await storedCount(sessionId)).toBe(1);
  });

  // Bug caught: a kill that leaves its dropped messages stored, so the next restart brings back what
  // the owner killed; and kill_agent's kept messages (a session the owner still holds) deleted.
  test("a kill deletes the stored messages it drops; a lead's kill keeps the ones the owner holds", async () => {
    const killed = await newSession();
    const kept = await newSession();
    await pauseModule.pauseSession(userId, killed, { by: 'agent', agentId: 1 });
    await pauseModule.pauseSession(userId, kept, { by: 'owner' });
    await pauseModule.pauseSession(userId, kept, { by: 'agent', agentId: 1 });
    deliverTo(killed, 'dropped', recorder().start);
    deliverTo(kept, 'kept for the owner', recorder().start);
    turns.dropHeld(killed, 'killByAgent');
    turns.dropHeld(kept, 'killByAgent');
    await heldStore.flushed(killed);
    await heldStore.flushed(kept);
    expect([await storedCount(killed), await storedCount(kept)]).toEqual([0, 1]);
  });

  // Bug caught: an image attached to a held message lost or its bytes not read back, and a held
  // message restored out of its stored order (an interrupt's follow-up is held ahead of the rest).
  test('a held message keeps its image, its sender and its place ahead of the others', async () => {
    const sessionId = await newSession();
    const imageId = crypto.randomUUID();
    const bytes = Buffer.from('not really a png');
    await sequelize.query(
      `INSERT INTO "sessionImages"
         ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "data")
       VALUES (:imageId, :sessionId, :userId, 'user', 'a.png', 'image/png', :size, 1, 1, :data)`,
      { replacements: { imageId, sessionId, userId, size: bytes.length, data: bytes } },
    );
    await pauseModule.pauseSession(userId, sessionId, { by: 'owner' });
    const sender = await newSession();
    const hold = holdState.holding.get(sessionId);
    expect(hold).toBeDefined();
    const start = recorder().start;
    turns.deliver(
      { sessionId, userId, agentId: 1, from: sender },
      { text: 'look', images: [{ imageId, mime: 'image/png', data: 'x', links: ['claim'] }] },
      start,
      true,
    );
    turns.startAfterStop({ sessionId, userId, agentId: 1, ahead: true }, 'older leftover', start, [
      'earlier-id',
    ]);
    const run = recorder();
    await restart(new Map([[sessionId, run]]));
    await pauseModule.resumeSession(userId, sessionId, 'owner');
    const [blocks] = run.prompts as Array<Array<unknown>>;
    expect(blocks?.[0]).toBe('older leftover');
    expect(blocks?.[1]).toEqual({
      text: 'look',
      images: [{ imageId, mime: 'image/png', data: bytes.toString('base64'), links: ['claim'] }],
    });
    expect(run.carried[0]?.[0]).toBe('earlier-id');
  });

  // Bug caught (#850, Chief: "when i hit resume all they all didnt resume"): a session still pausing
  // (its run open, waiting for a tool call) when the hub restarts holds nothing, so Resume all had
  // nothing to start it with and it never continued. Held at restore with its run cut, it gets the
  // carry-on message and Resume all starts one run with it, once; a second release starts nothing.
  // A session of another user that nothing holds is left as it is, run cut or not.
  test('a held session whose run the restart cut is resumed with a carry-on message, once', async () => {
    const pausing = await newSession();
    const other = await (
      await import('../database/models/User')
    ).default.create({
      email: 'hr2@test.local',
      password: 'unused',
      name: 'I',
    });
    const otherAccount = await (
      await import('../database/models/Account')
    ).default.create({
      userId: other.id,
      name: 'Claude',
      weeklyReset: new Date(),
    });
    const unheld = crypto.randomUUID();
    await Session.create({ id: unheld, accountId: otherAccount.id, userId: other.id });
    const unused = recorder();
    deliverTo(pausing, 'working', unused.start);
    turns.deliver({ sessionId: unheld, userId: other.id, agentId: 1 }, 'busy', unused.start, true);
    const toolCalls = await import('../modules/sessions/toolCalls');
    toolCalls.noteToolUse(pausing, {
      id: 'open-call',
      name: 'Bash',
      label: 'sleep',
      startedAt: new Date().toISOString(),
    });
    await pauseAllModule.pauseAll(userId);
    // still pausing: the run is open and nothing is held for it
    expect(turns.runningTurn(pausing)).toBeDefined();
    expect(turns.heldCount(pausing)).toBe(0);
    await Bun.sleep(50);

    const resumed = recorder();
    await restart(new Map([[pausing, resumed]]), [pausing, unheld]);
    expect(allHold.pausedAll(userId)).toBe(true);
    expect(turns.heldCount(pausing)).toBe(1);
    expect(turns.heldCount(unheld)).toBe(0);

    await pauseAllModule.resumeAll(userId);
    expect(resumed.prompts).toHaveLength(1);
    const blocks = resumed.prompts[0] as Array<string>;
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toContain('The hub restarted and ended your previous step');
    expect(blocks[1]).toContain('Carry on from where you stopped');
    await pauseModule.resumeSession(userId, pausing, 'owner');
    await pauseAllModule.resumeAll(userId);
    expect(resumed.prompts).toHaveLength(1);
    await heldStore.flushed(pausing);
    expect(await storedCount(pausing)).toBe(0);
  });
});
