import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type { startTurn } from '../modules/claude/execute';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * What a hub restart does with the sessions whose run it cut (modules/sessions/restartResume.ts), over
 * the real dispatch, turns, pause, reports and database modules with a stand-in for the agent runner.
 * A restart is simulated the way main.ts rebuilds the hub's state and held-restart.test.ts does:
 * the sessions' runs are left open in the database (the process that ran them is gone, and nothing of
 * them is in this process's memory), the in-memory holds are emptied, then reconcileRuns,
 * restorePauses, restoreAllPauses, restoreHeld and the restart-resume steps read the database.
 * High tier (data integrity and limits: a run the restart cut must go on once, a held one must not,
 * the lead must hear back once). Run with the compose stack up: see harness.ts.
 */

const GATED_MARK = 'keep this run open';

interface Run {
  sessionId: string;
  prompt: string;
  finished: boolean;
}

const runs: Array<Run> = [];
// The sessions whose runs stay open until released.
const gated = new Set<string>();
const gates = new Map<string, () => void>();

const stubRunner: typeof startTurn = (prompt, session, _options, { emit }) => {
  const text =
    typeof prompt === 'string' ? prompt : prompt.map((block) => String(block)).join('\n');
  const run: Run = { sessionId: session.id, prompt: text, finished: false };
  runs.push(run);
  const ended = Promise.withResolvers<boolean>();
  if (gated.has(session.id) || text.includes(GATED_MARK))
    gates.set(session.id, () => ended.resolve(false));
  else ended.resolve(false);
  const done = (async () => {
    await Bun.sleep(5);
    const cancelled = await ended.promise;
    run.finished = true;
    const reply = `done: ${text.slice(0, 40)}`;
    emit({ type: 'answer', block: 0, text: reply, sessionId: session.id });
    return {
      blocks: [{ kind: 'answer' as const, text: reply }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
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
  return {
    send: () => (run.finished ? null : crypto.randomUUID()),
    cancel: () => {
      ended.resolve(true);
    },
    done,
  };
};

let h: Harness;
let Session: typeof import('../database/models/Session').default;
let RunRow: typeof import('../database/models/Run').default;
let SessionMessage: typeof import('../database/models/SessionMessage').default;
let dispatchModule: typeof import('../modules/sessions/dispatch');
let holdState: typeof import('../modules/sessions/holdState');
let allHold: typeof import('../modules/sessions/allHold');
let heldRestore: typeof import('../modules/sessions/heldRestore');
let runLog: typeof import('../modules/sessions/runLog');
let pauseAllModule: typeof import('../modules/sessions/pauseAll');
let pauseModule: typeof import('../modules/sessions/pause');
let restartResume: typeof import('../modules/sessions/restartResume');
let turns: typeof import('../modules/sessions/turns');
let updateHubSettings: typeof import('../modules/settings/hubSettings').updateHubSettings;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
  ({ default: Session } = await import('../database/models/Session'));
  ({ default: RunRow } = await import('../database/models/Run'));
  ({ default: SessionMessage } = await import('../database/models/SessionMessage'));
  dispatchModule = await import('../modules/sessions/dispatch');
  holdState = await import('../modules/sessions/holdState');
  allHold = await import('../modules/sessions/allHold');
  heldRestore = await import('../modules/sessions/heldRestore');
  runLog = await import('../modules/sessions/runLog');
  pauseAllModule = await import('../modules/sessions/pauseAll');
  pauseModule = await import('../modules/sessions/pause');
  restartResume = await import('../modules/sessions/restartResume');
  turns = await import('../modules/sessions/turns');
  ({ updateHubSettings } = await import('../modules/settings/hubSettings'));
});

afterAll(async () => {
  for (const open of gates.values()) open();
  await h.stop();
});

afterEach(async () => {
  for (const open of gates.values()) open();
  gates.clear();
  gated.clear();
  await updateHubSettings({ maxRunningSessions: null });
});

const until = async <T>(find: () => T | undefined | Promise<T | undefined>): Promise<T> => {
  for (;;) {
    const found = await find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

interface World {
  user: number;
  project: number;
  agent: number;
}

const setUp = async (): Promise<World> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  const agent = await h.newAgent(user, { name: 'Worker', tools: ['Read'], projectIds: [project] });
  return { user, project, agent };
};

const runsOf = (sessionId: string): Array<Run> => runs.filter((run) => run.sessionId === sessionId);

// A session whose one run has ended and been recorded, as a finished session is, dispatched by
// `parent` when one is given (its first message is the parent's, recorded as the CLI's store does).
const endedSession = async (w: World, text: string, parent?: string): Promise<string> => {
  const sessionId = await dispatchModule.dispatch({
    userId: w.user,
    agentId: w.agent,
    projectId: w.project,
    text,
    skipRelevance: true,
    attach: dispatchModule.hubAttachOf,
    ...(parent === undefined ? {} : { parentSessionId: parent, fromSessionId: parent }),
  });
  await until(async () => {
    const row = await RunRow.findOne({ where: { sessionId } });
    return row?.endedAt === null || row === null ? undefined : true;
  });
  // the run's close, the settle and its report have gone through
  await Bun.sleep(30);
  return sessionId;
};

// A worker of `lead` whose first run has ended and reported to nobody: the lead is made its parent
// afterwards, so the first run's report cannot wake the lead into a run that the restart then cuts
// or that a test then counts (under load that race made the tests count a third wake-up).
const workerOf = async (w: World, text: string, lead: string): Promise<string> => {
  const sessionId = await endedSession(w, text);
  await Session.update({ parentSessionId: lead }, { where: { id: sessionId }, silent: true });
  return sessionId;
};

// What the process that ran the session left behind when the restart killed it: an open run row.
const leaveRunOpen = async (userId: number, sessionId: string): Promise<void> => {
  await RunRow.create({ runId: crypto.randomUUID(), sessionId, userId, startedAt: new Date() });
};

// The parent's message that started the work, recorded after the runs the session has had.
const parentSent = async (sessionId: string, parent: string): Promise<void> => {
  await SessionMessage.create({
    sessionId,
    subpath: '',
    type: 'user',
    payload: {},
    fromSessionId: parent,
  });
};

// What main.ts does at start, in its order, then what it does once the app is up.
const restart = async (
  userId: number,
): Promise<Awaited<ReturnType<typeof restartResume.resumeCutSessions>>> => {
  holdState.holding.clear();
  allHold.endAllHold(userId);
  await runLog.reconcileRuns();
  await pauseModule.restorePauses();
  await pauseAllModule.restoreAllPauses();
  await heldRestore.restoreHeld();
  await restartResume.restoreCutDispatchers();
  await heldRestore.releaseOrphanedHeld();
  return restartResume.resumeCutSessions();
};

const RESTART_NOTE = 'The hub restarted';

describe('sessions whose run a restart cut', () => {
  // Bug caught (card #856): a session running when the hub restarted sat idle until someone
  // messaged it. Each session: running and not held starts once with the restart's note; one that
  // is held (the owner's Pause) waits for Resume with the note held, as #97 built; one whose run
  // had ended, a retired one and one whose agent is gone start nothing, and none of them fails the
  // start of the rest.
  test('starts the unheld cut session once; held, ended, retired and agentless ones stay idle', async () => {
    const w = await setUp();
    const cut = await endedSession(w, 'work one');
    const held = await endedSession(w, 'work two');
    const ended = await endedSession(w, 'work three');
    const retired = await endedSession(w, 'work four');
    const agentless = crypto.randomUUID();
    await Session.create({
      id: agentless,
      userId: w.user,
      accountId: (await Session.findByPk(cut))?.accountId ?? 0,
    });
    await pauseModule.pauseSession(w.user, held, { by: 'owner' });
    await Session.update({ retired: true }, { where: { id: retired }, silent: true });
    for (const sessionId of [cut, held, retired, agentless]) await leaveRunOpen(w.user, sessionId);
    const before = new Map(
      [cut, held, ended, retired, agentless].map((id) => [id, runsOf(id).length]),
    );

    const resumed = await restart(w.user);

    await until(() => (runsOf(cut).length > before.get(cut)! ? true : undefined));
    await Bun.sleep(50);
    const added = (id: string): Array<Run> => runsOf(id).slice(before.get(id));
    expect(added(cut)).toHaveLength(1);
    expect(added(cut)[0]?.prompt).toContain(RESTART_NOTE);
    expect([held, ended, retired, agentless].map((id) => added(id).length)).toEqual([0, 0, 0, 0]);
    expect(resumed.started).toBe(1);
    expect(resumed.left.map(({ sessionId, why }) => [sessionId, why])).toEqual([
      [agentless, 'its agent is gone'],
    ]);
    // the held one waits for Resume with the carry-on held
    expect(turns.heldCount(held)).toBe(1);
    await pauseModule.resumeSession(w.user, held, 'owner');
    await until(() => (runsOf(held).length > before.get(held)! ? true : undefined));
    expect(added(held)[0]?.prompt).toContain(RESTART_NOTE);
  });

  // Bug caught (card #856): a restarted worker's report was lost, since who is owed it lives in
  // process memory (reports.ts) and the restart emptied it, so the lead that dispatched the worker
  // never heard back. The lead's idle session gets exactly one wake-up with the worker's report
  // when the restarted run finishes, whether or not the worker's earlier work was reported already:
  // a run the hub restarts is no run of the owner's, so every report is owed to the lead (card
  // #1688, which dropped "a worker already reported reports to nobody" for hub-started runs).
  test('each restarted worker reports to its lead once, whether it had reported before or not', async () => {
    const w = await setUp();
    const lead = await endedSession(w, 'lead');
    const owing = await workerOf(w, 'work for the lead', lead);
    const reported = await workerOf(w, 'older work', lead);
    // the lead's message is the newest thing in the worker that owes: no run ended since
    await parentSent(owing, lead);
    // and the other worker's message came before its run, which ended and reported
    await SessionMessage.create({
      sessionId: reported,
      subpath: '',
      type: 'user',
      payload: {},
      fromSessionId: lead,
      createdAt: new Date(Date.now() - 60_000),
    });
    for (const sessionId of [owing, reported]) await leaveRunOpen(w.user, sessionId);
    const leadRunsBefore = runsOf(lead).length;

    await restart(w.user);

    const wakeUps = (): Array<string> =>
      runsOf(lead)
        .slice(leadRunsBefore)
        .map((run) => run.prompt);
    await until(() => (wakeUps().length > 1 ? true : undefined));
    await Bun.sleep(100);
    const prompts = wakeUps();
    expect(prompts).toHaveLength(2);
    for (const worker of [owing, reported]) {
      expect(
        prompts.filter((prompt) => prompt.includes(`Session ${worker}: finished.`)),
      ).toHaveLength(1);
    }
  });

  // High tier (data a lead is owed). Bug caught (card #1688, lead handed off): the restart restored
  // the dispatcher of a cut worker to its raw parent, and the hand-off chain that carries a report
  // on to the lead's successor lives in process memory, which the restart emptied, so a report owed
  // to a handed-off lead went to the retired lead. The stored hand-off names the successor.
  test('a restarted worker of a handed-off lead reports to the lead’s successor', async () => {
    const w = await setUp();
    const lead = await endedSession(w, 'lead');
    const successor = await endedSession(w, 'successor');
    const owing = await workerOf(w, 'work for the lead', lead);
    await parentSent(owing, lead);
    await Session.update(
      { retired: true, replacedBySessionId: successor },
      { where: { id: lead }, silent: true },
    );
    await leaveRunOpen(w.user, owing);
    const successorRunsBefore = runsOf(successor).length;
    const leadRunsBefore = runsOf(lead).length;

    await restart(w.user);

    const wakeUps = (): Array<string> =>
      runsOf(successor)
        .slice(successorRunsBefore)
        .map((run) => run.prompt);
    await until(() => (wakeUps().length > 0 ? true : undefined));
    await Bun.sleep(100);
    expect(wakeUps()).toHaveLength(1);
    expect(wakeUps()[0]).toContain(`Session ${owing}: finished.`);
    expect(runsOf(lead)).toHaveLength(leadRunsBefore);
  });

  // Bug caught (card #856): a cut session that found no place under the running limit was logged
  // and left idle for good ("they all didn't resume"); started all at once they could also pass the
  // limit. With the limit at 3 and five cut sessions whose runs stay open, three start at once, the
  // limit is not exceeded, and the other two start, once each, as the first runs end.
  test('cut sessions beyond the running limit start as places free up', async () => {
    const w = await setUp();
    const sessions: Array<string> = [];
    for (let count = 0; count < 5; count += 1)
      sessions.push(await endedSession(w, `work ${count}`));
    for (const sessionId of sessions) {
      gated.add(sessionId);
      await leaveRunOpen(w.user, sessionId);
    }
    await updateHubSettings({ maxRunningSessions: 3 });
    const before = new Map(sessions.map((id) => [id, runsOf(id).length]));
    const startedNow = (): Array<string> =>
      sessions.filter((id) => runsOf(id).length > before.get(id)!);

    const resumed = await restart(w.user);

    expect(resumed.started).toBe(3);
    expect(resumed.left).toEqual([]);
    expect(resumed.waiting).toHaveLength(2);
    expect(startedNow()).toHaveLength(3);
    expect(turns.runningCount(w.user)).toBe(3);

    // places free up: each run that ends lets one waiting session start
    for (const sessionId of startedNow()) gates.get(sessionId)?.();
    await until(() => (startedNow().length === 5 ? true : undefined));
    await Bun.sleep(50);
    expect(startedNow()).toHaveLength(5);
    for (const sessionId of sessions) {
      expect(runsOf(sessionId).length - before.get(sessionId)!).toBe(1);
      expect(runsOf(sessionId).at(-1)?.prompt).toContain(RESTART_NOTE);
    }
    expect(turns.runningCount(w.user)).toBeLessThanOrEqual(3);
  });

  // Bug caught (card #856): a cut session waiting for a place that was then paused was dropped from
  // the waiting list with no carry-on held, so its Resume started nothing and it never went on.
  // Limit 1, two cut sessions: one starts, one waits; the waiting one is paused; a place frees and
  // nothing starts for it, its carry-on held; its Resume starts it once with the note.
  test('a waiting cut session paused before a place frees is started once by its Resume', async () => {
    const w = await setUp();
    const first = await endedSession(w, 'work first');
    const second = await endedSession(w, 'work second');
    for (const sessionId of [first, second]) {
      gated.add(sessionId);
      await leaveRunOpen(w.user, sessionId);
    }
    await updateHubSettings({ maxRunningSessions: 1 });
    const before = new Map([first, second].map((id) => [id, runsOf(id).length]));
    const added = (id: string): Array<Run> => runsOf(id).slice(before.get(id));

    const resumed = await restart(w.user);

    expect(resumed.started).toBe(1);
    expect(resumed.waiting).toHaveLength(1);
    const [startedId, waitingId] = added(first).length === 1 ? [first, second] : [second, first];
    await pauseModule.pauseSession(w.user, waitingId, { by: 'owner' });

    gates.get(startedId)?.();
    await until(() => (turns.heldCount(waitingId) === 1 ? true : undefined));
    await Bun.sleep(50);
    expect(added(waitingId)).toHaveLength(0);

    await pauseModule.resumeSession(w.user, waitingId, 'owner');
    await until(() => (added(waitingId).length > 0 ? true : undefined));
    await Bun.sleep(50);
    expect(added(waitingId)).toHaveLength(1);
    expect(added(waitingId)[0]?.prompt).toContain(RESTART_NOTE);
  });

  // Bug caught (card #1937, Chief 2026-12-09: Pause all, restart, Resume all): a worker whose run
  // Pause all had already ended at its tool call is not one the restart cut, so its lead was not
  // restored as its dispatcher (restoreCutDispatchers reads only the cut runs) and the report of
  // the run that follows its Resume reached nobody. It must carry on once and report to its lead once.
  test('a worker Pause all ended at its tool call carries on after a restart and Resume all, and reports once', async () => {
    const toolCalls = await import('../modules/sessions/toolCalls');
    const w = await setUp();
    const lead = await endedSession(w, 'lead');
    const worker = await dispatchModule.dispatch({
      userId: w.user,
      agentId: w.agent,
      projectId: w.project,
      text: `work for the lead, ${GATED_MARK}`,
      skipRelevance: true,
      attach: dispatchModule.hubAttachOf,
      parentSessionId: lead,
      fromSessionId: lead,
    });
    await until(() => (runsOf(worker).length > 0 ? true : undefined));
    toolCalls.noteToolUse(worker, {
      id: 'call-1',
      name: 'Bash',
      label: 'sleep',
      startedAt: new Date().toISOString(),
    });
    await pauseAllModule.pauseAll(w.user);
    toolCalls.noteToolResult(worker, 'call-1');
    await until(() => (turns.heldCount(worker) === 1 ? true : undefined));
    const leadRunsBefore = runsOf(lead).length;

    await restart(w.user);
    await pauseAllModule.resumeAll(w.user);
    await until(() => (runsOf(worker).length === 2 ? true : undefined));
    await Bun.sleep(300);

    const wakeUps = runsOf(lead).slice(leadRunsBefore);
    expect(wakeUps).toHaveLength(1);
    expect(wakeUps[0]?.prompt).toContain(`Session ${worker}: finished`);
    expect(runsOf(worker)).toHaveLength(2);
  });
});
