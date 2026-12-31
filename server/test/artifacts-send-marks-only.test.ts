import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { startTurn, TurnPrompt } from '../modules/claude/execute';
import { textOf } from '../modules/claude/turnInput';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The Send button of an artifact sends only its mark changes, with no text of its own, through
 * the real websocket and database, the agent runner replaced by a stub that records what the agent
 * was sent: a user flow.
 */

const prompts: Array<{ sessionId: string; text: string }> = [];

const stubRunner: typeof startTurn = (prompt: TurnPrompt, session, _options, { emit }) => {
  prompts.push({
    sessionId: session.id,
    text: typeof prompt === 'string' ? prompt : textOf(prompt.at(-1) ?? ''),
  });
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

const pin = { type: 'pin', points: [{ x: 5, y: 6 }] };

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
  const socket = h.connect(user);
  await socket.opened;
  socket.send({ type: 'send', agentId: agent.json.id, projectId, text: 'make an artifact' });
  const first = await socket.next((message) => message.type === 'turnEnd');
  const sessionId = first.sessionId as string;
  const { createArtifact } = await import('../modules/artifacts/artifacts');
  const made = await createArtifact(
    { userId: user, sessionId, agentId: agent.json.id as number },
    {
      title: 'Settings page',
      projectId,
      frames: [{ label: 'Page', kind: 'html' as const, content: '<h1>Settings</h1>' }],
    },
  );
  if (!made.ok) throw made.error;
  const artifactId = made.value.artifact.id;
  const frameId = made.value.frames[0]?.id ?? '';
  const drawn = await h.api(user, 'POST', `/api/v1/artifacts/${artifactId}/marks`, {
    version: 1,
    frameId,
    shape: pin,
    comment: 'move this left',
  });
  const markId = drawn.json.id as number;
  const marksOnlySend = async (): Promise<string> => {
    const before = socket.received.length;
    socket.send({ type: 'send', sessionId, text: '', artifactId });
    const turn = await socket.next(
      (message) => message.type === 'turnEnd' && socket.received.indexOf(message) >= before,
    );
    const delivered = prompts.filter((prompt) => prompt.sessionId === turn.sessionId).at(-1);
    return delivered?.text ?? '';
  };
  return { user, socket, markId, artifactId, marksOnlySend };
};

describe('a send of mark changes with no text', () => {
  test('Medium: a deleted mark alone is delivered as DELETED (bug: a send of only a deleted mark that delivers nothing, so the agent keeps acting on a mark Chief dropped)', async () => {
    const world = await setUp();
    await world.marksOnlySend();
    const { deleteMark } = await import('../modules/artifacts/markEdits');
    await deleteMark(world.user, world.artifactId, world.markId);
    const sent = await world.marksOnlySend();
    expect(sent).toContain('DELETED Mark 1');
    expect(sent).toContain('Drop it.');
    await world.socket.close();
  });

  test('Medium: a changed mark alone is delivered as CHANGED (bug: a send of only a changed mark that delivers nothing)', async () => {
    const world = await setUp();
    await world.marksOnlySend();
    const { editMark } = await import('../modules/artifacts/markEdits');
    await editMark(world.user, world.artifactId, world.markId, { comment: 'move it right' });
    const sent = await world.marksOnlySend();
    expect(sent).toContain('CHANGED Mark 1');
    expect(sent).toContain('Comment now: move it right');
    await world.socket.close();
  });
});
