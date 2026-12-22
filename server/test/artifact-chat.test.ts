import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, SessionRef, startTurn, TurnPrompt } from '../modules/claude/execute';
import { textOf } from '../modules/claude/turnInput';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * An artifact's chat follows its maker's hand-off chain, and a chat whose newest session is retired
 * starts a fresh session of the same agent (modules/sessions/artifactChat.ts), through the real app,
 * websocket and database with the agent runner replaced by a stub that records what each session
 * was sent. Bugs caught: a handed-off maker keeps the artifact's chat (messages go to a session that
 * no longer works); a retired chat brings its session back instead of starting a fresh one, or
 * starts one that is not primed; marks claimed for the message are lost or sent to no session; two
 * sends at once start two sessions; another user's artifact starts a session.
 */

interface RunnerCall {
  prompt: TurnPrompt;
  session: SessionRef;
  options: RunOptions;
}

const calls: Array<RunnerCall> = [];

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  calls.push({ prompt, session, options });
  const done = (async () => {
    await Bun.sleep(5);
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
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
  return { send: () => null, cancel: () => undefined, done };
};

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
});

afterAll(async () => {
  await h.stop();
});

const promptsOf = (sessionId: string): Array<string> =>
  calls
    .filter((call) => call.session.id === sessionId)
    .map((call) =>
      typeof call.prompt === 'string' ? call.prompt : textOf(call.prompt.at(-1) ?? ''),
    );

const setUp = async () => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = await h.api(user, 'POST', '/api/v1/projects', { name: 'Work' });
  const projectId = project.json.id as number;
  const agent = await h.api(user, 'POST', '/api/v1/agents', {
    name: 'Maker',
    definition: 'You are Maker.',
    defaultModel: 'haiku',
    defaultEffort: 'low',
    tools: ['Read'],
    ruleIds: [],
    runbookIds: [],
    roleIds: [],
    excludedRuleIds: [],
    excludedRunbookIds: [],
    projectIds: [projectId],
  });
  const agentId = agent.json.id as number;
  const socket = h.connect(user);
  await socket.opened;
  socket.send({ type: 'send', agentId, projectId, text: 'make an artifact' });
  const first = await socket.next((m) => m.type === 'turnEnd');
  const maker = first.sessionId as string;
  const { createArtifact } = await import('../modules/artifacts/artifacts');
  const made = await createArtifact(
    { userId: user, sessionId: maker, agentId },
    {
      title: 'Settings page',
      projectId,
      frames: [{ label: 'Page', kind: 'html' as const, content: '<h1>Settings</h1>' }],
    },
  );
  if (!made.ok) throw made.error;
  return {
    user,
    projectId,
    agentId,
    socket,
    maker,
    artifactId: made.value.artifact.id,
    frameId: made.value.frames[0]?.id ?? '',
  };
};

type World = Awaited<ReturnType<typeof setUp>>;

const chatOf = async (world: World): Promise<{ sessionId: string | null; ended: boolean }> => {
  const read = await h.api(world.user, 'GET', `/api/v1/artifacts/${world.artifactId}`);
  expect(read.status).toBe(200);
  return read.json.chat as { sessionId: string | null; ended: boolean };
};

const handOff = async (user: number, sessionId: string): Promise<string> => {
  const { handOffSession } = await import('../modules/sessions/handOff');
  const { id } = await handOffSession(user, sessionId, {
    state: 'nothing pushed',
    remaining: 'everything',
    traps: 'none',
  });
  return id;
};

const sentAnswer = async (socket: SocketClient, after: number): Promise<string> => {
  const answer = await socket.next((m) => m.type === 'sent' && socket.received.indexOf(m) >= after);
  return answer.sessionId as string;
};

describe('an artifact’s chat', () => {
  test('Medium: follows the maker through two hand-offs, and a send to the maker goes to the newest', async () => {
    const world = await setUp();
    const middle = await handOff(world.user, world.maker);
    const newest = await handOff(world.user, middle);
    expect(await chatOf(world)).toEqual({ sessionId: newest, ended: false });

    const after = world.socket.received.length;
    world.socket.send({
      type: 'send',
      sessionId: world.maker,
      artifactId: world.artifactId,
      text: 'wider please',
    });
    expect(await sentAnswer(world.socket, after)).toBe(newest);
    await world.socket.next((m) => m.type === 'turnEnd' && m.sessionId === newest);
    expect(promptsOf(newest).some((text) => text.includes('wider please'))).toBe(true);
    expect(promptsOf(world.maker).some((text) => text.includes('wider please'))).toBe(false);

    const stranger = await setUp();
    const strangerChat = stranger.maker;
    const otherAfter = world.socket.received.length;
    world.socket.send({
      type: 'send',
      sessionId: strangerChat,
      artifactId: world.artifactId,
      text: 'not yours',
    });
    await world.socket.next(
      (m) => m.type === 'error' && world.socket.received.indexOf(m) >= otherAfter,
    );
    expect(promptsOf(strangerChat).some((text) => text.includes('not yours'))).toBe(false);
    await world.socket.close();
    await stranger.socket.close();
  });

  test('High: a chat whose newest session is retired starts one fresh session of the same agent, primed, with the marks, and links to it', async () => {
    const world = await setUp();
    const newest = await handOff(world.user, world.maker);
    const retire = await h.api(world.user, 'PATCH', `/api/v1/sessions/${newest}`, {
      retired: true,
    });
    expect(retire.status).toBe(200);
    expect(await chatOf(world)).toEqual({ sessionId: newest, ended: true });
    const marked = await h.api(world.user, 'POST', `/api/v1/artifacts/${world.artifactId}/marks`, {
      version: 1,
      frameId: world.frameId,
      shape: { type: 'pin', points: [{ x: 5, y: 6 }] },
      comment: 'move this left',
    });
    expect(marked.status).toBe(201);

    const after = world.socket.received.length;
    world.socket.send({
      type: 'send',
      sessionId: world.maker,
      artifactId: world.artifactId,
      text: 'carry on',
    });
    const fresh = await sentAnswer(world.socket, after);
    expect([world.maker, newest]).not.toContain(fresh);
    await world.socket.next((m) => m.type === 'turnEnd' && m.sessionId === fresh);

    const [prompt] = promptsOf(fresh);
    expect(prompt).toContain(world.artifactId);
    expect(prompt).toContain('Settings page');
    expect(prompt).toContain('latest version 1');
    expect(prompt).toContain('carry on');
    expect(prompt).toContain('move this left');
    const row = await h.api(world.user, 'GET', `/api/v1/sessions/${fresh}`);
    expect([row.json.agentId, row.json.projectId]).toEqual([world.agentId, world.projectId]);
    expect((await h.api(world.user, 'GET', `/api/v1/sessions/${newest}`)).json.retired).toBe(true);
    expect(await chatOf(world)).toEqual({ sessionId: fresh, ended: false });
    const { default: ArtifactMark } = await import('../database/models/ArtifactMark');
    const sent = await ArtifactMark.findAll({ where: { artifactId: world.artifactId } });
    expect(sent.map((mark) => mark.sentSessionId)).toEqual([fresh]);
    await world.socket.close();
  });

  test('High: two sends at once to an ended chat start one session', async () => {
    const world = await setUp();
    const { default: Session } = await import('../database/models/Session');
    await h.api(world.user, 'PATCH', `/api/v1/sessions/${world.maker}`, { retired: true });
    const second = h.connect(world.user);
    await second.opened;
    const sessionsBefore = await Session.count({ where: { userId: world.user } });
    const send = {
      type: 'send',
      sessionId: world.maker,
      artifactId: world.artifactId,
    } as const;
    const before = world.socket.received.length;
    world.socket.send({ ...send, text: 'one' });
    second.send({ ...send, text: 'two' });
    const [fromFirst, fromSecond] = await Promise.all([
      sentAnswer(world.socket, before),
      sentAnswer(second, 0),
    ]);
    expect(fromFirst).toBe(fromSecond);
    expect(await Session.count({ where: { userId: world.user } })).toBe(sessionsBefore + 1);
    await world.socket.close();
    await second.close();
  });
});
