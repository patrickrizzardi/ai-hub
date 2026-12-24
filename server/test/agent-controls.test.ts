import { withDispatchCard } from './dispatchCard';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { textOf as messageText } from '../modules/claude/turnInput';
import { isBusy } from '../modules/sessions/turns';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Pause, Stop, Kill and Resume as the owner and the agents use them, over the real app, database,
 * turns and hold rules, with the agent runner replaced by a stub (harness.ts). A turn whose text
 * starts with `TOOL <name>` opens a tool call called <name> and keeps it open until release(<name>),
 * then answers it and carries on (the next model step) until it is cancelled or released with
 * finish(<name>).
 */

interface Run {
  sessionId: string;
  prompt: string;
  blocks: Array<string>;
  options: RunOptions;
  sent: Array<string>;
  cancelled: boolean;
  finished: boolean;
  toolResults: Array<string>;
}

const runs: Array<Run> = [];
const toolGates = new Map<string, () => void>();
const finishGates = new Map<string, () => void>();
const release = (name: string): void => toolGates.get(name)?.();
const finish = (name: string): void => finishGates.get(name)?.();

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : messageText(prompt.at(-1) ?? '');

const stubRunner: typeof startTurn = (prompt, session, options, { emit, openingId }) => {
  const blocks = (typeof prompt === 'string' ? [prompt] : prompt).map(messageText);
  const text = newestText(prompt);
  if (openingId !== undefined)
    emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
  const run: Run = {
    sessionId: session.id,
    prompt: text,
    blocks,
    options,
    sent: [],
    cancelled: false,
    finished: false,
    toolResults: [],
  };
  runs.push(run);
  const ended = Promise.withResolvers<boolean>();
  const sentMessages: Array<{ id: string; text: string }> = [];
  const tool = /^TOOL (\S+)/.exec(text)?.[1];
  const done = (async () => {
    await Bun.sleep(5);
    if (tool !== undefined) {
      emit({
        type: 'toolUse',
        id: tool,
        name: 'Bash',
        label: `sleep ${tool}`,
        startedAt: new Date().toISOString(),
        sessionId: session.id,
      });
      const toolDone = Promise.withResolvers<void>();
      toolGates.set(tool, () => toolDone.resolve());
      const first = await Promise.race([
        toolDone.promise.then(() => 'result'),
        ended.promise.then(() => 'cancel'),
      ]);
      if (first === 'result') {
        run.toolResults.push(tool);
        emit({
          type: 'toolResult',
          id: tool,
          ok: true,
          output: 'ok',
          durationMs: 1,
          sessionId: session.id,
        });
        // the next model step: runs until cancelled or finished
        const finishing = Promise.withResolvers<void>();
        finishGates.set(tool, () => finishing.resolve());
        await Promise.race([finishing.promise, ended.promise]);
        // released: the run ends on its own, as the header says
        ended.resolve(false);
      } else {
        // the cancel kills the running command: its result is an error
        emit({
          type: 'toolResult',
          id: tool,
          ok: false,
          output: 'killed',
          durationMs: 1,
          sessionId: session.id,
        });
      }
    } else {
      await ended.promise;
    }
    return ended.promise;
  })();
  if (tool === undefined) {
    // a plain turn ends on its own
    ended.resolve(false);
  }
  const result = done.then(async (cancelled) => {
    run.finished = true;
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled,
      terminalReason: cancelled ? 'aborted_tools' : null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: `done: ${text}` }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled,
      terminalReason: cancelled ? 'aborted_tools' : null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: cancelled ? sentMessages : [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  });
  return {
    send: (message) => {
      if (run.finished) return null;
      const id = crypto.randomUUID();
      run.sent.push(messageText(message));
      sentMessages.push({ id, text: messageText(message) });
      return id;
    },
    pending: () => sentMessages.length,
    cancel: () => {
      run.cancelled = true;
      ended.resolve(true);
    },
    done: result,
  };
};

let h: Harness;

beforeAll(async () => {
  ({ hasToolCall: hasToolCallNow } = await import('../modules/sessions/toolCalls'));
  h = await startHarness({
    runner: stubRunner,
  });
});

afterAll(async () => {
  for (const open of toolGates.values()) open();
  for (const open of finishGates.values()) open();
  await h.stop();
});

const until = async <T>(find: () => T | undefined, what = 'condition'): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const found = find();
    if (found !== undefined) return found;
    if (Date.now() - started > 2000) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(2);
  }
};

const HUB_TOOLS = [
  'mcp__hub__agent_status',
  'mcp__hub__dispatch_agent',
  'mcp__hub__kill_agent',
  'mcp__hub__stop_agent',
  'mcp__hub__pause_agent',
  'mcp__hub__resume_agent',
  'mcp__hub__wait_for_agents',
];

interface World {
  user: number;
  project: number;
  manager: number;
  lead: number;
  worker: number;
  managerSeat: number;
  leadSeat: number;
  workerSeat: number;
}

// manager -> lead -> worker
const setUp = async (): Promise<World> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.newProject(user, 'alpha');
  const tools = ['Read', ...HUB_TOOLS];
  const manager = await h.newAgent(user, { name: 'Manager', tools, projectIds: [project] });
  const lead = await h.newAgent(user, { name: 'Lead', tools, projectIds: [project] });
  const worker = await h.newAgent(user, { name: 'Worker', tools, projectIds: [project] });
  const managerSeat = await h.newSeat(user, manager);
  const leadSeat = await h.newSeat(user, lead);
  const workerSeat = await h.newSeat(user, worker);
  await h.newLine(user, managerSeat, leadSeat, 'delegate');
  await h.newLine(user, leadSeat, workerSeat, 'delegate');
  return { user, project, manager, lead, worker, managerSeat, leadSeat, workerSeat };
};

const ownerStart = async (w: World, agentId: number, text: string): Promise<Run> => {
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  await dispatch({
    userId: w.user,
    agentId,
    projectId: w.project,
    text,
    attach: hubAttachOf,
  });
  return until(() => runs.find((run) => run.prompt === text), `run for ${text}`);
};

const ownerSend = async (w: World, sessionId: string, text: string): Promise<void> => {
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  await dispatch({ userId: w.user, sessionId, text, attach: hubAttachOf });
};

const toolsOf =
  (run: Run) =>
  async (tool: string, input: Record<string, unknown>): Promise<string> => {
    const definition = (run.options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    const out = (await definition.handler(await withDispatchCard(tool, input), {
      signal: new AbortController().signal,
    })) as ToolText;
    return out.content.map((part) => part.text).join('\n');
  };

const runsOf = (sessionId: string): Array<Run> => runs.filter((run) => run.sessionId === sessionId);

const control = async (
  w: World,
  sessionId: string,
  verb: string,
  body?: unknown,
): Promise<{ status: number; json: any }> =>
  h.api(w.user, 'POST', `/api/v1/agent-controls/${sessionId}/${verb}`, body);

const outcomesOf = (json: any): Record<string, string> =>
  Object.fromEntries(json.sessions.map((s: any) => [s.sessionId, s.outcome]));

const session = async (w: World, sessionId: string): Promise<any> =>
  (await h.api(w.user, 'GET', `/api/v1/sessions/${sessionId}`)).json;

// Waits until the stub's tool call of each run is open in the hub (the preview lists it).
const toolCallsOpen = async (sessionIds: Array<string>): Promise<void> => {
  await until(
    () => (sessionIds.every((id) => hasToolCallNow(id)) ? true : undefined),
    'tool calls open',
  );
};

let hasToolCallNow: (id: string) => boolean = () => false;

const settle = async (): Promise<void> => {
  await Bun.sleep(40);
};

describe('owner verbs, per agent', () => {
  test('PAUSE lets the tool call finish, then holds; resume continues in order, no loss', async () => {
    const w = await setUp();
    const run = await ownerStart(w, w.worker, 'TOOL p1');
    const id = run.sessionId;
    const res = await control(w, id, 'pause');
    expect(res.status).toBe(200);
    expect(outcomesOf(res.json)).toEqual({ [id]: 'deferred' });
    await settle();
    // not interrupted while the tool call runs
    expect(run.cancelled).toBe(false);
    expect(run.finished).toBe(false);
    // Bug caught (#700 item 6): a page loaded while pausing has no live event of the open call, so
    // the header read "waiting for its tool call"; the view names it
    expect(await session(w, id)).toMatchObject({ pause: 'pausing', openToolName: 'Bash' });
    // a message sent meanwhile waits
    await ownerSend(w, id, 'second');
    release('p1');
    await until(() => (run.finished ? true : undefined), 'run to end after tool call');
    expect(run.toolResults).toEqual(['p1']);
    await settle();
    expect(await session(w, id)).toMatchObject({ pause: 'paused', openToolName: null });
    expect((await session(w, id)).hold).toMatchObject({ owner: true, stopped: false });
    expect(runsOf(id)).toHaveLength(1);
    const resumed = await control(w, id, 'resume');
    expect(outcomesOf(resumed.json)).toEqual({ [id]: 'applied' });
    const next = await until(() => runsOf(id)[1], 'second run after resume');
    // the note first, the held message after, in order
    expect(next.blocks.at(-1)).toContain('second');
    expect(next.blocks.some((b) => b.includes('paused you'))).toBe(true);
    finish('p1');
  });

  test('STOP interrupts now and holds; resume continues in order', async () => {
    const w = await setUp();
    const run = await ownerStart(w, w.worker, 'TOOL s1');
    const id = run.sessionId;
    const res = await control(w, id, 'stop');
    expect(outcomesOf(res.json)).toEqual({ [id]: 'applied' });
    expect(run.cancelled).toBe(true);
    await ownerSend(w, id, 'after-stop-1');
    await ownerSend(w, id, 'after-stop-2');
    await settle();
    expect(runsOf(id)).toHaveLength(1);
    const view = await session(w, id);
    expect(view.hold).toMatchObject({ owner: true, stopped: true });
    await control(w, id, 'resume');
    const next = await until(() => runsOf(id)[1], 'run after resume');
    const joined = next.blocks.join('|');
    expect(joined.indexOf('stopped you')).toBeLessThan(joined.indexOf('after-stop-1'));
    expect(joined.indexOf('after-stop-1')).toBeLessThan(joined.indexOf('after-stop-2'));
    finish('s1');
  });

  test('STOP on a session already held by PAUSE (suspect)', async () => {
    const w = await setUp();
    const run = await ownerStart(w, w.worker, 'TOOL sp1');
    const id = run.sessionId;
    await toolCallsOpen([id]);
    await control(w, id, 'pause');
    release('sp1');
    await until(() => (run.finished ? true : undefined));
    await settle();
    const before = await session(w, id);
    expect(before.hold.stopped).toBe(false);
    const stop = await control(w, id, 'stop');
    const after = await session(w, id);
    // the verb changed the hold from Pause to Stop, so it must not answer `unchanged`
    expect(after.hold.stopped).toBe(true);
    expect(outcomesOf(stop.json)[id]).toBe('applied');
    // idempotent now
    const again = await control(w, id, 'stop');
    expect(outcomesOf(again.json)[id]).toBe('unchanged');
  });

  test('KILL drops the step and unread messages, no report up, can be messaged again', async () => {
    const w = await setUp();
    const leadRun = await ownerStart(w, w.lead, 'TOOL k-lead');
    const call = toolsOf(leadRun);
    const out = await call('dispatch_agent', {
      agentId: w.worker,
      projectId: w.project,
      text: 'TOOL k-worker',
    });
    const workerId = /sessionId: (\S+)/.exec(out)?.[1] as string;
    const workerRun = await until(() => runsOf(workerId)[0]);
    // an unread message pushed into the worker's open run
    await ownerSend(w, workerId, 'unread-one');
    expect(workerRun.sent).toEqual(['unread-one']);
    const runsBefore = runs.length;
    const res = await control(w, workerId, 'kill');
    expect(outcomesOf(res.json)).toEqual({ [workerId]: 'applied' });
    expect(workerRun.cancelled).toBe(true);
    await settle();
    // no report up: the lead got nothing, no new run anywhere
    expect(runs.length).toBe(runsBefore);
    expect(leadRun.sent).toEqual([]);
    // no hold left, and the session can be messaged again, with the dropped message gone
    const view = await session(w, workerId);
    expect(view.hold).toBeNull();
    await ownerSend(w, workerId, 'fresh');
    const again = await until(() => runsOf(workerId)[1], 'run after kill');
    expect(again.blocks).toEqual(['fresh']);
    // killing a held session drops what waited
    await control(w, workerId, 'pause');
    await ownerSend(w, workerId, 'waits');
    await settle();
    const k2 = await control(w, workerId, 'kill');
    expect(outcomesOf(k2.json)[workerId]).toBe('applied');
    await ownerSend(w, workerId, 'after-kill-2');
    await settle();
    const third = runsOf(workerId)[2];
    expect(third?.blocks).toEqual(['after-kill-2']);
    finish('k-lead');
  });

  const leadWithWorker = async (w: World, tag: string) => {
    const leadRun = await ownerStart(w, w.lead, `TOOL ${tag}-lead`);
    const out = await toolsOf(leadRun)('dispatch_agent', {
      agentId: w.worker,
      projectId: w.project,
      text: `TOOL ${tag}-worker`,
    });
    const workerId = /sessionId: (\S+)/.exec(out)?.[1] as string;
    const workerRun = await until(() => runsOf(workerId)[0]);
    await toolCallsOpen([leadRun.sessionId, workerId]);
    return { leadRun, leadId: leadRun.sessionId, workerRun, workerId };
  };

  test('High: a verb on a lead also held, stopped or killed its dispatched agents; letFinish names only the session itself', async () => {
    const w = await setUp();
    const { leadRun, leadId, workerRun, workerId } = await leadWithWorker(w, 'd');
    const preview = await h.api(
      w.user,
      'GET',
      `/api/v1/agent-controls/preview?sessionId=${leadId}`,
    );
    expect(preview.json.sessions.map((entry: any) => entry.sessionId)).toEqual([leadId]);
    // a letFinish naming another session, one it dispatched included, is refused
    for (const letFinish of [[crypto.randomUUID()], [workerId]]) {
      expect((await control(w, leadId, 'stop', { letFinish })).status).toBe(400);
      expect((await control(w, leadId, 'kill', { letFinish })).status).toBe(400);
    }
    expect(leadRun.cancelled).toBe(false);
    const pause = await control(w, leadId, 'pause');
    expect(outcomesOf(pause.json)).toEqual({ [leadId]: 'deferred' });
    const stop = await control(w, leadId, 'stop');
    expect(outcomesOf(stop.json)).toEqual({ [leadId]: 'applied' });
    expect(leadRun.cancelled).toBe(true);
    await settle();
    expect(workerRun.cancelled).toBe(false);
    expect((await session(w, workerId)).hold).toBeNull();
    // Resume of the lead releases the lead only: a hold on the worker stands
    await control(w, workerId, 'pause');
    const resumed = await control(w, leadId, 'resume');
    expect(outcomesOf(resumed.json)).toEqual({ [leadId]: 'applied' });
    expect((await session(w, workerId)).hold).toMatchObject({ owner: true });
    finish('d-lead');
  });

  test('High: Kill and letFinish on a lead act on it alone', async () => {
    const w = await setUp();
    const { leadRun, leadId, workerRun, workerId } = await leadWithWorker(w, 'dk');
    const kill = await control(w, leadId, 'kill', { letFinish: [leadId] });
    expect(outcomesOf(kill.json)).toEqual({ [leadId]: 'deferred' });
    await settle();
    expect(leadRun.cancelled).toBe(false);
    release('dk-lead');
    await until(() => (leadRun.finished ? true : undefined), 'lead killed at its boundary');
    expect(leadRun.toolResults).toEqual(['dk-lead']);
    expect(workerRun.cancelled).toBe(false);
    expect((await session(w, workerId)).hold).toBeNull();
    const killNow = await control(w, workerId, 'kill');
    expect(outcomesOf(killNow.json)).toEqual({ [workerId]: 'applied' });
    finish('dk-worker');
    finish('dk-lead');
  });

  test("High: a held lead's dispatched agent reports, and the report waits for the lead's Resume", async () => {
    const w = await setUp();
    const { leadRun, leadId, workerRun, workerId } = await leadWithWorker(w, 'hl');
    await control(w, leadId, 'stop');
    expect(leadRun.cancelled).toBe(true);
    release('hl-worker');
    await until(() => (workerRun.toolResults.length > 0 ? true : undefined), 'worker tool result');
    finish('hl-worker');
    await until(() => (workerRun.finished ? true : undefined), 'worker to finish');
    await settle();
    await settle();
    expect(runsOf(leadId)).toHaveLength(1);
    expect(runsOf(workerId)).toHaveLength(1);
    await control(w, leadId, 'resume');
    const next = await until(() => runsOf(leadId)[1], 'lead run after Resume');
    expect(next.blocks.join('|')).toContain('done: TOOL hl-worker');
    finish('hl-lead');
  });
});

describe('ownership', () => {
  test("another user's session is a 404 for every verb and the preview", async () => {
    const w = await setUp();
    const run = await ownerStart(w, w.worker, 'TOOL own1');
    const other = await h.newUser();
    for (const verb of ['pause', 'stop', 'kill', 'resume']) {
      const res = await h.api(other, 'POST', `/api/v1/agent-controls/${run.sessionId}/${verb}`);
      expect(res.status).toBe(404);
    }
    const preview = await h.api(
      other,
      'GET',
      `/api/v1/agent-controls/preview?sessionId=${run.sessionId}`,
    );
    expect(preview.status).toBe(404);
    expect(run.cancelled).toBe(false);
    finish('own1');
    release('own1');
  });
});

describe('live dialog socket', () => {
  test('controlsWatch pushes tool call, then hold, in real time', async () => {
    const w = await setUp();
    const socket = h.connect(w.user);
    await socket.opened;
    const run = await ownerStart(w, w.worker, 'TOOL ws1');
    const id = run.sessionId;
    socket.send({ type: 'controlsWatch', scope: { kind: 'agent', sessionId: id } });
    await socket.next((m) => m.type === 'controlsPreview');
    const withCall = await socket.next(
      (m) =>
        m.type === 'controlsPreview' &&
        m.preview.sessions.some((s: any) => s.sessionId === id && s.toolCall !== null),
    );
    expect(withCall.preview.sessions[0].toolCall.name).toBe('Bash');
    await control(w, id, 'stop');
    const held = await socket.next(
      (m) =>
        m.type === 'controlsPreview' &&
        m.preview.sessions.some(
          (s: any) => s.sessionId === id && s.hold?.stopped === true && s.state === 'idle',
        ),
    );
    expect(held.preview.sessions[0].toolCall).toBeNull();
    // another user's session is refused
    const other = await h.newUser();
    const stranger = h.connect(other);
    await stranger.opened;
    stranger.send({ type: 'controlsWatch', scope: { kind: 'agent', sessionId: id } });
    await Bun.sleep(300);
    expect(stranger.received.some((m: any) => m.type === 'controlsPreview')).toBe(false);
    await socket.close();
    await stranger.close();
  });
});

describe('live dialog socket, several watches on one connection', () => {
  // Bug: the page shares one socket, so the Pause all bar's watch and a Stop dialog's would replace each other; an open tab running the old client, which names no scopeKey, must still get its single replaceable watch. Tier: Medium (the live Stop and Kill dialogs).
  test('a keyed watch of each scope runs side by side, ends alone, and a keyless one still replaces the keyless one', async () => {
    const w = await setUp();
    const socket = h.connect(w.user);
    await socket.opened;
    const run = await ownerStart(w, w.worker, 'TOOL multi1');
    const id = run.sessionId;
    const previewOf = (kind: 'all' | 'agent') => (m: any) =>
      m.type === 'controlsPreview' && m.preview.scope.kind === kind;

    socket.send({ type: 'controlsWatch', scope: { kind: 'all' }, scopeKey: 'all' });
    socket.send({
      type: 'controlsWatch',
      scope: { kind: 'agent', sessionId: id },
      scopeKey: `agent:${id}`,
    });
    await socket.next(previewOf('all'));
    await socket.next(previewOf('agent'));
    release('multi1');
    finish('multi1');
    await socket.next(previewOf('all'));
    await socket.next(previewOf('agent'));

    socket.send({ type: 'controlsUnwatch', scopeKey: `agent:${id}` });
    await Bun.sleep(100);
    const before = socket.received.length;
    await control(w, id, 'stop');
    await socket.next(previewOf('all'));
    await Bun.sleep(300);
    expect(socket.received.slice(before).some((m: any) => previewOf('agent')(m))).toBe(false);

    const beforeKeyless = socket.received.length;
    socket.send({ type: 'controlsWatch', scope: { kind: 'agent', sessionId: id } });
    await Bun.sleep(500);
    expect(socket.received.slice(beforeKeyless).some((m: any) => previewOf('agent')(m))).toBe(true);
    socket.send({ type: 'controlsWatch', scope: { kind: 'all' } });
    await Bun.sleep(500);
    const afterReplace = socket.received.length;
    await control(w, id, 'resume');
    await socket.next(previewOf('all'));
    await Bun.sleep(300);
    expect(
      socket.received.slice(afterReplace).filter((m: any) => previewOf('agent')(m)).length,
    ).toBe(0);
    await socket.close();
  });
});

describe('preview of reports owed', () => {
  const previewEntryOf = async (w: World, sessionId: string) => {
    const { controlsPreview } = await import('../modules/sessions/controlsPreview');
    const preview = await controlsPreview(w.user, { kind: 'all' });
    return preview.sessions.find((entry) => entry.sessionId === sessionId);
  };

  test('Medium: preview undercounted owed reports (stored-parent fallback ignored), owner-typed run owes none', async () => {
    const w = await setUp();
    const { default: Session } = await import('../database/models/Session');
    const { dispatch, hubAttachOf, sendHubMessage } = await import('../modules/sessions/dispatch');
    const leadRun = await ownerStart(w, w.lead, 'TOOL ow-lead');
    const first = await ownerStart(w, w.worker, 'ow-w1');
    const workerId = first.sessionId;
    await until(() => (first.finished ? true : undefined), 'first run to end');
    await Session.update({ parentSessionId: leadRun.sessionId }, { where: { id: workerId } });
    await settle();
    await sendHubMessage(w.user, workerId, 'TOOL ow-w2', null);
    const second = await until(() => runsOf(workerId)[1], 'hub-message run');
    await toolCallsOpen([workerId]);
    expect(await previewEntryOf(w, workerId)).toMatchObject({
      state: 'running',
      pendingReports: 1,
    });
    release('ow-w2');
    await until(() => (second.toolResults.length > 0 ? true : undefined), 'second tool result');
    finish('ow-w2');
    await until(() => (second.finished ? true : undefined), 'second run to end');
    await settle();
    await dispatch({
      userId: w.user,
      sessionId: workerId,
      text: 'TOOL ow-w3',
      attach: hubAttachOf,
      revive: true,
    });
    await until(() => runsOf(workerId)[2], 'owner-typed run');
    await toolCallsOpen([workerId]);
    expect(await previewEntryOf(w, workerId)).toMatchObject({
      state: 'running',
      pendingReports: 0,
    });
    finish('ow-w3');
    finish('ow-lead');
  });
});

describe('reports up', () => {
  const idleLeadWithWorker = async (w: World, name: string) => {
    const leadRun = await ownerStart(w, w.lead, `lead-${name}`);
    const workerId = /sessionId: (\S+)/.exec(
      await toolsOf(leadRun)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.project,
        text: `TOOL ${name}`,
      }),
    )?.[1] as string;
    await until(() => (leadRun.finished ? true : undefined));
    const workerRun = await until(() => runsOf(workerId)[0]);
    await toolCallsOpen([workerId]);
    return { leadRun, workerId, workerRun };
  };

  test('Kill sends no report to an idle lead', async () => {
    const w = await setUp();
    const { leadRun, workerId, workerRun } = await idleLeadWithWorker(w, 'rk');
    const before = runs.length;
    await control(w, workerId, 'kill');
    await until(() => (workerRun.finished ? true : undefined));
    await settle();
    await settle();
    expect(runs.length).toBe(before);
    expect(runsOf(leadRun.sessionId)).toHaveLength(1);
  });
});

describe('hold release', () => {
  test("an owner hold blocks a lead's message, dispatch and resume_agent; Resume releases; a session dispatched by a held lead runs", async () => {
    const w = await setUp();
    const leadRun = await ownerStart(w, w.lead, 'TOOL h-lead');
    const call = toolsOf(leadRun);
    const out = await call('dispatch_agent', {
      agentId: w.worker,
      projectId: w.project,
      text: 'TOOL h-worker',
    });
    const workerId = /sessionId: (\S+)/.exec(out)?.[1] as string;
    const workerRun = await until(() => runsOf(workerId)[0]);
    await control(w, workerId, 'stop');
    expect(workerRun.cancelled).toBe(true);
    // the lead messages it (dispatch_agent to the session), then resumes it
    const sent = await call('dispatch_agent', { sessionId: workerId, text: 'from-lead' });
    expect(sent).toContain('sessionId:');
    await settle();
    expect(runsOf(workerId)).toHaveLength(1);
    const resumed = await call('resume_agent', { sessionId: workerId });
    expect(resumed).toContain('The owner holds this session');
    await settle();
    expect(runsOf(workerId)).toHaveLength(1);
    expect((await session(w, workerId)).hold).toMatchObject({ owner: true });
    // the lead pauses it too; the owner's hold still wins after the lead's resume
    await call('pause_agent', { sessionId: workerId });
    await call('resume_agent', { sessionId: workerId });
    await settle();
    expect(runsOf(workerId)).toHaveLength(1);
    expect((await session(w, workerId)).hold).toMatchObject({ owner: true, agentHold: false });
    // the owner's hold on the lead holds that one session: what it dispatches runs
    await control(w, leadRun.sessionId, 'pause');
    const afterHold = await call('dispatch_agent', {
      agentId: w.worker,
      projectId: w.project,
      text: 'child-of-held',
    });
    expect(afterHold).not.toContain('created held');
    await until(() => runs.find((r) => r.prompt === 'child-of-held'), 'child of the held lead');
    await control(w, leadRun.sessionId, 'resume');
    await control(w, workerId, 'resume');
    await until(() => runsOf(workerId)[1], 'worker run after owner resume');
    const blocks = runsOf(workerId)[1]?.blocks.join('|') ?? '';
    expect(blocks).toContain('from-lead');
    finish('h-lead');
  });

  test("an agent's hold is released by its lead; the owner's wins; Resume all spares agents' holds", async () => {
    const w = await setUp();
    const mgrRun = await ownerStart(w, w.manager, 'TOOL a-mgr');
    const mgr = toolsOf(mgrRun);
    const leadId = /sessionId: (\S+)/.exec(
      await mgr('dispatch_agent', { agentId: w.lead, projectId: w.project, text: 'TOOL a-lead' }),
    )?.[1] as string;
    const leadRun = await until(() => runsOf(leadId)[0]);
    const lead = toolsOf(leadRun);
    const workerId = /sessionId: (\S+)/.exec(
      await lead('dispatch_agent', { agentId: w.worker, projectId: w.project, text: 'TOOL a-w' }),
    )?.[1] as string;
    const workerRun = await until(() => runsOf(workerId)[0]);
    const stopped = await lead('stop_agent', { sessionId: workerId });
    expect(stopped).toContain('stopped and held');
    expect(workerRun.cancelled).toBe(true);
    await ownerSend(w, workerId, 'owner-msg');
    await settle();
    expect(runsOf(workerId)).toHaveLength(1);
    const r1 = await lead('resume_agent', { sessionId: workerId });
    expect(r1).toContain('started a new run');
    const second = await until(() => runsOf(workerId)[1], 'worker run after lead resume');
    expect(second.blocks.join('|')).toContain('owner-msg');
    // owner hold + agent hold; Resume all releases only owner holds
    await lead('pause_agent', { sessionId: workerId });
    await control(w, workerId, 'pause');
    expect((await session(w, workerId)).hold).toMatchObject({ owner: true, agentHold: true });
    const all = await h.api(w.user, 'POST', '/api/v1/pause-all/resume');
    expect(all.status).toBe(200);
    await settle();
    const afterAll = await session(w, workerId);
    expect(afterAll.hold).toMatchObject({ owner: false, agentHold: true });
    await lead('resume_agent', { sessionId: workerId });
    expect((await session(w, workerId)).hold).toBeNull();
    // the manager holds the lead and (by cascade) the worker; the lead may release itself
    await mgr('pause_agent', { sessionId: leadId });
    expect((await session(w, leadId)).hold).toMatchObject({ agentHold: true });
    expect((await session(w, workerId)).hold).toMatchObject({ agentHold: true });
    const selfResume = await mgr('resume_agent', { sessionId: leadId });
    expect(selfResume).toContain('resumed');
    expect((await session(w, leadId)).hold).toBeNull();
    expect((await session(w, workerId)).hold).toBeNull();
    finish('a-mgr');
    finish('a-lead');
  });

  // Bug caught (#698 item 2): a dispatch under Pause all (here the stored hold a restart brings back,
  // which covers every session) told the lead the new agent starts when the pause is resumed with
  // resume_agent; it starts on the owner's Resume all. Medium tier.
  test('an agent dispatched during Pause all is told Resume all releases it, and starts then', async () => {
    const w = await setUp();
    const leadRun = await ownerStart(w, w.lead, 'TOOL pa-lead');
    const { sequelize } = await import('../database/models');
    await sequelize.query(`UPDATE "users" SET "allPausedAt" = now() WHERE "id" = :userId`, {
      replacements: { userId: w.user },
    });
    await (await import('../modules/sessions/pauseAll')).restoreAllPauses();
    const answer = await toolsOf(leadRun)('dispatch_agent', {
      agentId: w.worker,
      projectId: w.project,
      text: 'born-in-pause-all',
    });
    expect(answer).toContain('created held');
    expect(answer).toContain("the owner's Resume all releases it");
    expect(answer).not.toContain('resume_agent');
    await settle();
    expect(runs.find((run) => run.prompt === 'born-in-pause-all')).toBeUndefined();
    await h.api(w.user, 'POST', '/api/v1/pause-all/resume');
    await until(
      () => runs.find((run) => run.prompt === 'born-in-pause-all'),
      'new agent after Resume all',
    );
    finish('pa-lead');
  });

  // Bug caught (#700 note 7a): a lead's kill_agent on a session the owner holds dropped the messages
  // waiting behind the owner's hold, though kill_agent says the owner's hold stands and they wait.
  test("a lead's kill_agent on an owner-held session keeps its messages for the owner's Resume", async () => {
    const w = await setUp();
    const leadRun = await ownerStart(w, w.lead, 'TOOL ka-lead');
    const call = toolsOf(leadRun);
    const workerId = /sessionId: (\S+)/.exec(
      await call('dispatch_agent', { agentId: w.worker, projectId: w.project, text: 'TOOL ka-w' }),
    )?.[1] as string;
    await until(() => runsOf(workerId)[0]);
    await control(w, workerId, 'stop');
    await call('dispatch_agent', { sessionId: workerId, text: 'waits-for-owner' });
    await call('pause_agent', { sessionId: workerId });
    expect((await session(w, workerId)).hold).toMatchObject({ owner: true, agentHold: true });
    await call('kill_agent', { sessionId: workerId });
    // the agent's hold ended with the kill; the owner's stands
    expect((await session(w, workerId)).hold).toMatchObject({ owner: true, agentHold: false });
    await settle();
    expect(runsOf(workerId)).toHaveLength(1);
    await control(w, workerId, 'resume');
    const second = await until(() => runsOf(workerId)[1], 'worker run after owner resume');
    expect(second.blocks.join('|')).toContain('waits-for-owner');
    finish('ka-lead');
  });

  test('double Pause arms once: one note, one follow-up', async () => {
    const w = await setUp();
    const run = await ownerStart(w, w.worker, 'TOOL dp1');
    const id = run.sessionId;
    await control(w, id, 'pause');
    await control(w, id, 'pause');
    release('dp1');
    await until(() => (run.finished ? true : undefined));
    await settle();
    await control(w, id, 'resume');
    const next = await until(() => runsOf(id)[1], 'run after resume');
    await settle();
    expect(next.blocks.filter((b) => b.includes('paused you'))).toHaveLength(2);
    expect(runsOf(id)).toHaveLength(2);
    finish('dp1');
  });

  test('Pause then Stop while the tool call runs: one interrupt, Stop wins', async () => {
    const w = await setUp();
    const run = await ownerStart(w, w.worker, 'TOOL ps1');
    const id = run.sessionId;
    await control(w, id, 'pause');
    const stop = await control(w, id, 'stop');
    expect(outcomesOf(stop.json)[id]).toBe('applied');
    expect(run.cancelled).toBe(true);
    await settle();
    await control(w, id, 'resume');
    const next = await until(() => runsOf(id)[1], 'run after resume');
    await settle();
    expect(next.blocks.join('|')).toContain('stopped you');
    expect(runsOf(id)).toHaveLength(2);
    finish('ps1');
  });
});

describe('retired sessions', () => {
  test("a retired held session isn't counted in the bar or the preview", async () => {
    const w = await setUp();
    const run = await ownerStart(w, w.worker, 'TOOL r1');
    const id = run.sessionId;
    await control(w, id, 'stop');
    let state = (await h.api(w.user, 'GET', '/api/v1/pause-all')).json;
    expect(state.pausedOwn).toBe(1);
    await ownerSend(w, id, 'waiting');
    const patch = await h.api(w.user, 'PATCH', `/api/v1/sessions/${id}`, { retired: true });
    expect(patch.status).toBe(200);
    state = (await h.api(w.user, 'GET', '/api/v1/pause-all')).json;
    expect(state.pausedOwn).toBe(0);
    expect(state.held).toBe(0);
    const preview = await h.api(w.user, 'GET', '/api/v1/agent-controls/preview');
    expect(preview.json.sessions.find((s: any) => s.sessionId === id)).toBeUndefined();
    const view = await session(w, id);
    expect(view.hold).toBeNull();
  });
});

describe('all verbs and tools', () => {
  test('stop all, resume all, kill all over HTTP', async () => {
    const w = await setUp();
    const run = await ownerStart(w, w.worker, 'TOOL all1');
    const stopped = await h.api(w.user, 'POST', '/api/v1/pause-all/stop');
    expect(stopped.status).toBe(200);
    expect(run.cancelled).toBe(true);
    await ownerSend(w, run.sessionId, 'later');
    const resumed = await h.api(w.user, 'POST', '/api/v1/pause-all/resume');
    expect(resumed.json.allPaused).toBe(false);
    const next = await until(() => runsOf(run.sessionId)[1], 'run after resume all');
    expect(next.blocks.join('|')).toContain('later');
    const killed = await h.api(w.user, 'POST', '/api/v1/pause-all/kill');
    expect(killed.status).toBe(200);
    finish('all1');
  });
});

// Bug caught (Chief, 2026-11-30, Pause all): a lead inside wait_for_agents on agents that the same
// hold froze stayed "Pausing" for the whole wait limit, because a hold waits for the running tool call
// and the call waited for agents that would never report. High tier (session hold state machine).
describe('a hold on the caller ends its wait_for_agents', () => {
  interface HoldCase {
    name: string;
    // hold first, then begin the wait (the order Pause all happens to choose)
    holdBeforeWait: boolean;
    hold: (w: World, ids: { manager: Run; lead: string }) => Promise<unknown>;
  }
  const cases: Array<HoldCase> = [
    {
      name: "a lead's pause_agent landing during the wait",
      holdBeforeWait: false,
      hold: async (_w, { manager, lead }) => toolsOf(manager)('pause_agent', { sessionId: lead }),
    },
    {
      name: "the owner's pause landing during the wait",
      holdBeforeWait: false,
      hold: async (w, { lead }) => control(w, lead, 'pause'),
    },
    {
      name: 'Pause all landing during the wait',
      holdBeforeWait: false,
      hold: async (w) => h.api(w.user, 'POST', '/api/v1/pause-all/pause'),
    },
    {
      name: "the owner's pause standing before the wait begins",
      holdBeforeWait: true,
      hold: async (w, { lead }) => control(w, lead, 'pause'),
    },
    {
      name: 'Pause all standing before the wait begins',
      holdBeforeWait: true,
      hold: async (w) => h.api(w.user, 'POST', '/api/v1/pause-all/pause'),
    },
  ];

  test.each(cases)('$name: the wait answers, the run ends, the session is held', async (held) => {
    const { isWaitingFor } = await import('../modules/sessions/runState');
    const { heldNow } = await import('../modules/sessions/holdState');
    const { runningTurn } = await import('../modules/sessions/turns');
    const w = await setUp();
    const tag = Math.random().toString(36).slice(2, 8);
    const managerRun = await ownerStart(w, w.manager, `TOOL m-${tag}`);
    const leadId = /sessionId: (\S+)/.exec(
      await toolsOf(managerRun)('dispatch_agent', {
        agentId: w.lead,
        projectId: w.project,
        text: `TOOL l-${tag}`,
      }),
    )?.[1] as string;
    const leadRun = await until(() => runsOf(leadId)[0]);
    await toolsOf(leadRun)('dispatch_agent', {
      agentId: w.worker,
      projectId: w.project,
      text: `TOOL x-${tag}`,
    });
    await toolCallsOpen([leadId]);
    const ids = { manager: managerRun, lead: leadId };
    if (held.holdBeforeWait) await held.hold(w, ids);
    const answered = toolsOf(leadRun)('wait_for_agents', {});
    if (!held.holdBeforeWait) {
      await until(() => (isWaitingFor(leadId, 'agents') ? true : undefined), 'the wait to block');
      await held.hold(w, ids);
    }
    // a hang here is the bug: the test's own timeout fails it
    const text = await answered;
    expect(text).toContain('ended early because your session was paused or stopped');
    expect(text).toContain('still running');
    // the hold lets the running tool call finish, then ends the run
    expect(leadRun.finished).toBe(false);
    release(`l-${tag}`);
    await until(() => (leadRun.finished ? true : undefined), 'the lead run to end');
    expect(runningTurn(leadId)).toBeUndefined();
    expect(heldNow(leadId, w.user)).toBe(true);
  });
});

// Bug caught (Chief, 2026-11-30): a lead that is not paused waited its whole limit on agents that were
// all paused, killed or done, because nothing it waited on could still report and nothing told the
// wait. High tier (session hold state machine). Every wait judges the sessions it waits on, whatever
// depth it sits at in the tree.
describe('a wait_for_agents ends when nothing it waits on can report', () => {
  const CLOSING = 'Nothing you wait on is running, so this wait stopped early';
  interface Step {
    // `tag` makes the tool call names of one case its own
    act: (w: World, children: Array<string>, tag: string) => Promise<unknown>;
    // the wait is answered once this step is done
    answered: boolean;
  }
  interface StalledCase {
    name: string;
    children: number;
    // done before the wait begins
    before?: Step['act'];
    // the wait names its children (a wait with no ids covers only the agents still running)
    named?: boolean;
    steps: Array<Step>;
    texts: Array<string>;
  }
  const pauseChild =
    (index: number): Step['act'] =>
    async (w, children) =>
      control(w, children[index] as string, 'pause');
  const cases: Array<StalledCase> = [
    {
      name: 'its only child is paused during the wait',
      children: 1,
      steps: [{ act: pauseChild(0), answered: true }],
      texts: [CLOSING, 'paused or stopped by the owner'],
    },
    {
      name: 'one child paused and one running keeps the wait going until the running one finishes',
      children: 2,
      steps: [
        { act: pauseChild(0), answered: false },
        {
          act: async (_w, children, tag) => {
            release(`c1-${tag}`);
            // the run goes on to its next model step once the tool call has answered
            await until(
              () =>
                runsOf(children[1] as string)[0]?.toolResults.includes(`c1-${tag}`)
                  ? true
                  : undefined,
              'the second child tool call to answer',
            );
            finish(`c1-${tag}`);
          },
          answered: true,
        },
      ],
      texts: [CLOSING, 'paused or stopped by the owner', 'done: TOOL c1-'],
    },
    {
      // the owner's kill hands the killed run's report to the wait, so the wait ends on it; the paused
      // sibling can report nothing more
      name: 'a child is killed during the wait while its sibling is paused',
      children: 2,
      steps: [
        { act: pauseChild(0), answered: false },
        {
          act: async (w, children) => control(w, children[1] as string, 'kill'),
          answered: true,
        },
      ],
      texts: [CLOSING, 'paused or stopped by the owner', 'stopped before it finished'],
    },
    {
      name: 'every child is held already when the wait begins',
      children: 2,
      before: async (w, children, tag) => {
        await pauseChild(0)(w, children, tag);
        await pauseChild(1)(w, children, tag);
      },
      steps: [],
      texts: [CLOSING, 'paused or stopped by the owner'],
    },
    {
      // a hold cuts a run at its tool call, leaving the session idle and owing its result: the answer
      // must still name the holder and say not to wait on it again (not "its result already reached you")
      name: 'a child held and already idle when the wait begins is marked held, with the closing line',
      children: 1,
      named: true,
      before: async (w, children, tag) => {
        await pauseChild(0)(w, children, tag);
        release(`c0-${tag}`);
        await until(() => (isBusy(children[0] as string) ? undefined : true), 'the child to idle');
      },
      steps: [],
      texts: [CLOSING, 'idle; it is paused or stopped by the owner', 'when it is resumed'],
    },
  ];

  test.each(cases)('$name', async (held) => {
    const { isWaitingFor } = await import('../modules/sessions/runState');
    const w = await setUp();
    const tag = Math.random().toString(36).slice(2, 8);
    const leadRun = await ownerStart(w, w.lead, `TOOL l-${tag}`);
    const leadId = leadRun.sessionId;
    const children: Array<string> = [];
    for (let index = 0; index < held.children; index += 1) {
      const dispatched = await toolsOf(leadRun)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.project,
        text: `TOOL c${index}-${tag}`,
      });
      children.push(/sessionId: (\S+)/.exec(dispatched)?.[1] as string);
    }
    await toolCallsOpen(children);
    await held.before?.(w, children, tag);
    let text: string | null = null;
    const answered = toolsOf(leadRun)(
      'wait_for_agents',
      held.named === true ? { sessionIds: children } : {},
    ).then((out) => {
      text = out;
      return out;
    });
    if (held.steps.length === 0) await answered;
    else
      await until(() => (isWaitingFor(leadId, 'agents') ? true : undefined), 'the wait to block');
    for (const step of held.steps) {
      await step.act(w, children, tag);
      if (step.answered) await answered;
      else {
        // the wait goes on: still blocked, nothing answered
        expect(text).toBeNull();
        expect(isWaitingFor(leadId, 'agents')).toBe(true);
      }
    }
    // a hang above is the bug: the test's own timeout fails it
    const final = await answered;
    for (const part of held.texts) expect(final).toContain(part);
    expect(isWaitingFor(leadId, 'agents')).toBe(false);
    finish(`l-${tag}`);
    for (let index = 0; index < held.children; index += 1) finish(`c${index}-${tag}`);
  });
});

// Bug caught (Chief, 2026-11-30): the end of a wait must hold at every depth. A waits on B, B waits on
// C, and no session in the chain may be left waiting once the sessions under it cannot report. High
// tier (session hold state machine).
describe('a chain of wait_for_agents ends from the bottom up', () => {
  interface ChainCase {
    name: string;
    act: (w: World, ids: { top: Run; middle: string; bottom: string }) => Promise<unknown>;
    // the top wait answers on its own once the act is done; else it answers when the middle run ends
    topAnswersAtOnce: boolean;
    middleText: string;
    topText: string;
  }
  const cases: Array<ChainCase> = [
    {
      name: 'the bottom agent is paused and the middle lead is not',
      act: async (w, { bottom }) => control(w, bottom, 'pause'),
      topAnswersAtOnce: false,
      middleText: 'Nothing you wait on is running, so this wait stopped early',
      topText: 'done: TOOL l-',
    },
    {
      name: "the top lead's pause_agent on the middle lead cascades to the bottom agent",
      act: async (_w, { top, middle }) => toolsOf(top)('pause_agent', { sessionId: middle }),
      topAnswersAtOnce: true,
      middleText: 'ended early because your session was paused or stopped',
      topText: 'Nothing you wait on is running, so this wait stopped early',
    },
    {
      name: 'Pause all',
      act: async (w) => h.api(w.user, 'POST', '/api/v1/pause-all/pause'),
      topAnswersAtOnce: true,
      middleText: 'ended early because your session was paused or stopped',
      topText: 'ended early because your session was paused or stopped',
    },
  ];

  test.each(cases)('$name: no wait in the chain is left waiting', async (held) => {
    const { isWaitingFor } = await import('../modules/sessions/runState');
    const w = await setUp();
    const tag = Math.random().toString(36).slice(2, 8);
    const topRun = await ownerStart(w, w.manager, `TOOL m-${tag}`);
    const middleId = /sessionId: (\S+)/.exec(
      await toolsOf(topRun)('dispatch_agent', {
        agentId: w.lead,
        projectId: w.project,
        text: `TOOL l-${tag}`,
      }),
    )?.[1] as string;
    const middleRun = await until(() => runsOf(middleId)[0]);
    const bottomId = /sessionId: (\S+)/.exec(
      await toolsOf(middleRun)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.project,
        text: `TOOL x-${tag}`,
      }),
    )?.[1] as string;
    await toolCallsOpen([middleId, bottomId]);
    const topId = topRun.sessionId;
    let topText: string | null = null;
    const topAnswered = toolsOf(topRun)('wait_for_agents', {}).then((out) => {
      topText = out;
      return out;
    });
    const middleAnswered = toolsOf(middleRun)('wait_for_agents', {});
    await until(
      () => (isWaitingFor(topId, 'agents') && isWaitingFor(middleId, 'agents') ? true : undefined),
      'both waits to block',
    );
    await held.act(w, { top: topRun, middle: middleId, bottom: bottomId });
    // a hang in either wait is the bug: the test's own timeout fails it
    expect(await middleAnswered).toContain(held.middleText);
    expect(isWaitingFor(middleId, 'agents')).toBe(false);
    if (!held.topAnswersAtOnce) {
      // the middle lead still runs, so its result can still come: the top wait goes on until it ends
      expect(topText).toBeNull();
      expect(isWaitingFor(topId, 'agents')).toBe(true);
      release(`l-${tag}`);
      await until(
        () => (middleRun.toolResults.includes(`l-${tag}`) ? true : undefined),
        'l result',
      );
      finish(`l-${tag}`);
    }
    expect(await topAnswered).toContain(held.topText);
    expect(isWaitingFor(topId, 'agents')).toBe(false);
    finish(`m-${tag}`);
    finish(`x-${tag}`);
  });
});
