import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Message, RunOptions, startTurn } from '../modules/claude/execute';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * Chat reactions (sessions/reactions/*, transport/http/reactions.ts): the real app and database,
 * with the agent runner replaced by a stub that keeps each turn open until the test ends it,
 * records the prompt a turn opened with and every message sent into it, and reports a message
 * delivered only when the test says the agent read it. Medium tier: the endpoint flows, with the
 * refusals a caller handles differently.
 */

interface Run {
  sessionId: string;
  prompt: string;
  openingId: string;
  sent: Array<{ id: string; text: string }>;
  emit: (event: Record<string, unknown>) => void;
  end: () => void;
}

const runs: Array<Run> = [];

const textOf = (message: Message | Array<Message>): string =>
  typeof message === 'string' ? message : JSON.stringify(message);

const stubRunner: typeof startTurn = (
  prompt,
  session,
  _options: RunOptions,
  { emit, openingId },
) => {
  const ended = Promise.withResolvers<void>();
  const run: Run = {
    sessionId: session.id,
    prompt: textOf(prompt),
    openingId: openingId ?? '',
    sent: [],
    emit: (event) => {
      emit({ ...event, sessionId: session.id } as Parameters<typeof emit>[0]);
    },
    end: () => ended.resolve(),
  };
  runs.push(run);
  const done = (async () => {
    await ended.promise;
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
  return {
    send: (message, given) => {
      if (ended.promise === undefined) return null;
      const id = given ?? crypto.randomUUID();
      run.sent.push({ id, text: textOf(message) });
      return id;
    },
    cancel: () => ended.resolve(),
    done,
  };
};

let h: Harness;
let owner: number;
let stranger: number;
let ownerSocket: SocketClient;

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner });
  owner = await h.newUser();
  stranger = await h.newUser();
  await h.newAccount(owner);
  ownerSocket = h.connect(owner);
  await ownerSocket.opened;
});

afterAll(async () => {
  for (const run of runs) run.end();
  await ownerSocket.close();
  await h.stop();
});

const until = async <T>(find: () => Promise<T | undefined>): Promise<T> => {
  for (;;) {
    const found = await find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

const runsOf = (sessionId: string): Array<Run> => runs.filter((run) => run.sessionId === sessionId);

const MESSAGE_TEXT = 'The migration is ready.\n\nIt   keeps every row.';
const MESSAGE_QUOTE = 'The migration is ready. It keeps every row.';

interface Fixture {
  sessionId: string;
  assistantId: string;
  userEntryId: string;
  toolOnlyId: string;
  first: Run;
}

let projectCount = 0;
const newSession = async (): Promise<Fixture> => {
  projectCount += 1;
  const project = await h.newProject(owner, `reactions-${projectCount}`);
  const agent = await h.newAgent(owner, {
    name: 'Builder',
    tools: ['Read'],
    projectIds: [project],
  });
  const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
  const sessionId = await dispatch({
    userId: owner,
    agentId: agent,
    projectId: project,
    text: 'Build it.',
    attach: hubAttachOf,
  });
  const first = await until(async () => Promise.resolve(runsOf(sessionId)[0]));
  const { sessionStore } = await import('../modules/claude/sessionStore');
  const at = (second: number): string =>
    new Date(Date.UTC(2026, 11, 1, 6, 0, second)).toISOString();
  const entry = (type: 'user' | 'assistant', content: unknown, second: number) => ({
    type,
    uuid: crypto.randomUUID(),
    timestamp: at(second),
    message: { role: type, content },
  });
  const assistant = entry('assistant', [{ type: 'text', text: MESSAGE_TEXT }], 1);
  const user = entry('user', 'Please build it.', 2);
  const toolOnly = entry(
    'assistant',
    [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }],
    3,
  );
  await sessionStore.append({ projectKey: 'unused', sessionId }, [
    assistant,
    user,
    toolOnly,
  ] as Parameters<typeof sessionStore.append>[1]);
  return {
    sessionId,
    assistantId: assistant.uuid,
    userEntryId: user.uuid,
    toolOnlyId: toolOnly.uuid,
    first,
  };
};

const idleSession = async (): Promise<Fixture> => {
  const fixture = await newSession();
  fixture.first.end();
  await until(async () => {
    const session = await h.api(owner, 'GET', `/api/v1/sessions/${fixture.sessionId}`);
    return session.json.state === 'idle' ? true : undefined;
  });
  return fixture;
};

const react = async (
  fixture: Fixture,
  emoji: string,
  user: number = owner,
  targetId: string = fixture.assistantId,
) =>
  h.api(user, 'POST', `/api/v1/sessions/${fixture.sessionId}/reactions`, {
    targetKind: 'message',
    targetId,
    emoji,
  });

const pushed = async (id: string, state: string) =>
  ownerSocket.next(
    (message) =>
      message.type === 'rowUpdated' &&
      message.kind === 'reaction' &&
      message.row.id === id &&
      message.row.state === state,
  );

const listed = async (fixture: Fixture) =>
  (await h.api(owner, 'GET', `/api/v1/sessions/${fixture.sessionId}/reactions`)).json.reactions;

describe('adding a reaction', () => {
  test('an idle agent starts a turn that holds the emoji and the message it was on, and the row turns delivered when the agent reads it', async () => {
    const fixture = await idleSession();
    const answer = await react(fixture, '👍');
    expect(answer.status).toBe(201);
    expect(answer.json).toMatchObject({
      sessionId: fixture.sessionId,
      targetKind: 'message',
      targetId: fixture.assistantId,
      emoji: '👍',
      quote: MESSAGE_QUOTE,
      removedAt: null,
    });
    const second = await until(async () => Promise.resolve(runsOf(fixture.sessionId)[1]));
    expect(second.prompt).toContain(`The owner reacted 👍 to your message: ‘${MESSAGE_QUOTE}’`);

    second.emit({ type: 'messageDelivered', id: second.openingId });
    const delivered = await pushed(answer.json.id, 'delivered');
    expect(delivered.row.deliveredAt).not.toBeNull();
    expect(delivered.row.messageId).toBe(second.openingId);
    second.end();
  });

  test('a busy agent is sent the reaction into its running turn, the row stays queued until the agent reads it', async () => {
    const fixture = await newSession();
    const answer = await react(fixture, '🎉');
    expect(answer.status).toBe(201);
    expect(answer.json.state).toBe('queued');
    expect(runsOf(fixture.sessionId)).toHaveLength(1);
    const [sent] = fixture.first.sent;
    expect(sent?.text).toContain(`The owner reacted 🎉 to your message: ‘${MESSAGE_QUOTE}’`);
    expect((await listed(fixture))[0]).toMatchObject({ state: 'queued', messageId: sent?.id });

    fixture.first.emit({ type: 'messageDelivered', id: sent?.id });
    const delivered = await pushed(answer.json.id, 'delivered');
    expect(delivered.row.messageId).toBe(sent?.id);
    expect((await listed(fixture))[0]).toMatchObject({ state: 'delivered' });
    fixture.first.end();
  });

  test('the same emoji on the same message twice is one reaction and one message to the agent', async () => {
    const fixture = await newSession();
    const first = await react(fixture, '👍');
    const again = await react(fixture, '👍');
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.json.id).toBe(first.json.id);
    expect(fixture.first.sent).toHaveLength(1);
    expect((await react(fixture, '❤️')).status).toBe(201);
    expect(fixture.first.sent).toHaveLength(2);
    fixture.first.end();
  });

  test('a reaction to an image or a file the agent shared quotes its name, and one to a file the owner uploaded is refused', async () => {
    const fixture = await newSession();
    const { sequelize } = await import('../database/models');
    const [imageId, fileId, uploadedId] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];
    const owned = { sessionId: fixture.sessionId, userId: owner };
    await sequelize.query(
      `INSERT INTO "sessionImages"
         ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "path", "data")
       VALUES ($1, $2, $3, 'agent', 'chart.png', 'image/png', 2, 1, 1, '/work/chart.png', $4)`,
      { bind: [imageId, owned.sessionId, owned.userId, Buffer.from([1, 2])] },
    );
    const insertFile = `INSERT INTO "sessionFiles"
         ("id", "sessionId", "userId", "name", "kind", "mime", "bytes", "text", "data", "source", "path")
       VALUES ($1, $2, $3, $4, 'text', 'text/plain', 2, 'hi', $7, $5, $6)`;
    await sequelize.query(insertFile, {
      bind: [
        fileId,
        owned.sessionId,
        owned.userId,
        'report.txt',
        'agent',
        '/work/report.txt',
        Buffer.from('hi'),
      ],
    });
    await sequelize.query(insertFile, {
      bind: [
        uploadedId,
        owned.sessionId,
        owned.userId,
        'mine.txt',
        'user',
        null,
        Buffer.from('hi'),
      ],
    });
    const path = `/api/v1/sessions/${fixture.sessionId}/reactions`;
    const image = await h.api(owner, 'POST', path, {
      targetKind: 'image',
      targetId: imageId,
      emoji: '👍',
    });
    const file = await h.api(owner, 'POST', path, {
      targetKind: 'file',
      targetId: fileId,
      emoji: '👍',
    });
    expect([image.status, image.json.quote]).toEqual([201, 'chart.png']);
    expect([file.status, file.json.quote]).toEqual([201, 'report.txt']);
    expect(fixture.first.sent.map((sent) => sent.text)).toEqual([
      'The owner reacted 👍 to the image you shared: ‘chart.png’',
      'The owner reacted 👍 to the file you shared: ‘report.txt’',
    ]);
    const uploaded = await h.api(owner, 'POST', path, {
      targetKind: 'file',
      targetId: uploadedId,
      emoji: '👍',
    });
    expect(uploaded.status).toBe(404);
    fixture.first.end();
  });

  test('a user message, a message with no text, an unknown message and a non-emoji are refused with a named reason and send nothing', async () => {
    const fixture = await newSession();
    const user = await react(fixture, '👍', owner, fixture.userEntryId);
    expect([user.status, user.json.code]).toEqual([400, 'notReactable']);
    const toolOnly = await react(fixture, '👍', owner, fixture.toolOnlyId);
    expect([toolOnly.status, toolOnly.json.code]).toEqual([400, 'notReactable']);
    const unknown = await react(fixture, '👍', owner, crypto.randomUUID());
    expect(unknown.status).toBe(404);
    for (const emoji of ['', 'a', '👍👍']) {
      expect((await react(fixture, emoji)).status).toBe(400);
    }
    expect(fixture.first.sent).toHaveLength(0);
    expect(await listed(fixture)).toEqual([]);
    fixture.first.end();
  });

  test("another user's session answers 404 and stores nothing", async () => {
    const fixture = await newSession();
    expect((await react(fixture, '👍', stranger)).status).toBe(404);
    expect(
      (await h.api(stranger, 'GET', `/api/v1/sessions/${fixture.sessionId}/reactions`)).status,
    ).toBe(404);
    const mine = await react(fixture, '👍');
    expect((await h.api(stranger, 'DELETE', `/api/v1/reactions/${mine.json.id}`)).status).toBe(404);
    expect((await h.api(stranger, 'POST', `/api/v1/reactions/${mine.json.id}/retry`)).status).toBe(
      404,
    );
    expect((await listed(fixture))[0].removedAt).toBeNull();
    fixture.first.end();
  });
});

describe('removing a reaction', () => {
  test('a removed reaction stays listed with removedAt, tells the agent once, and removing it again is a no-op', async () => {
    const fixture = await newSession();
    const added = await react(fixture, '👍');
    fixture.first.emit({ type: 'messageDelivered', id: fixture.first.sent[0]?.id });
    await pushed(added.json.id, 'delivered');

    const removed = await h.api(owner, 'DELETE', `/api/v1/reactions/${added.json.id}`);
    expect(removed.status).toBe(200);
    expect(removed.json.removedAt).not.toBeNull();
    expect(fixture.first.sent[1]?.text).toBe(
      `The owner removed their 👍 reaction from your message: ‘${MESSAGE_QUOTE}’`,
    );
    expect(removed.json.removalMessageId).toBe(fixture.first.sent[1]?.id ?? null);

    const again = await h.api(owner, 'DELETE', `/api/v1/reactions/${added.json.id}`);
    expect([again.status, again.json.removedAt]).toEqual([200, removed.json.removedAt]);
    expect(fixture.first.sent).toHaveLength(2);
    expect(await listed(fixture)).toEqual([expect.objectContaining({ id: added.json.id })]);

    const readded = await react(fixture, '👍');
    expect([readded.status, readded.json.id === added.json.id]).toEqual([201, false]);
    fixture.first.end();
  });
});

describe('a reaction after the page is reloaded', () => {
  test('is listed again by GET with its state, so nothing depends on the socket push', async () => {
    const fixture = await newSession();
    const added = await react(fixture, '🚀');
    fixture.first.emit({ type: 'messageDelivered', id: fixture.first.sent[0]?.id });
    await pushed(added.json.id, 'delivered');
    const afterReload = await h.api(
      owner,
      'GET',
      `/api/v1/sessions/${fixture.sessionId}/reactions`,
    );
    expect(afterReload.json.reactions).toEqual([
      {
        ...added.json,
        state: 'delivered',
        deliveredAt: expect.any(String),
        messageId: fixture.first.sent[0]?.id,
      },
    ]);
    fixture.first.end();
  });
});

describe('a reaction that did not reach the agent', () => {
  test('is marked failed when the run errors before the agent reads it, and Retry sends it again', async () => {
    const fixture = await newSession();
    const added = await react(fixture, '👀');
    fixture.first.emit({ type: 'error', message: 'The CLI crashed' });
    const failed = await pushed(added.json.id, 'failed');
    expect(failed.row.failure).toContain('The CLI crashed');

    const removedFailed = await react(fixture, '🙏');
    expect(removedFailed.status).toBe(201);
    fixture.first.end();
    await until(async () => {
      const session = await h.api(owner, 'GET', `/api/v1/sessions/${fixture.sessionId}`);
      return session.json.state === 'idle' ? true : undefined;
    });
    const retried = await h.api(owner, 'POST', `/api/v1/reactions/${added.json.id}/retry`);
    expect(retried.status).toBe(200);
    const next = await until(async () => Promise.resolve(runsOf(fixture.sessionId)[1]));
    expect(next.prompt).toContain('The owner reacted 👀 to your message');
    next.emit({ type: 'messageDelivered', id: next.openingId });
    await pushed(added.json.id, 'delivered');

    const notFailed = await h.api(owner, 'POST', `/api/v1/reactions/${added.json.id}/retry`);
    expect(notFailed.status).toBe(409);
    next.end();
  });

  test('a failed reaction that is removed tells the agent nothing', async () => {
    const fixture = await newSession();
    const added = await react(fixture, '👀');
    fixture.first.emit({ type: 'error', message: 'The CLI crashed' });
    await pushed(added.json.id, 'failed');
    const sentBefore = fixture.first.sent.length;
    const removed = await h.api(owner, 'DELETE', `/api/v1/reactions/${added.json.id}`);
    expect([removed.status, removed.json.removedAt === null]).toEqual([200, false]);
    expect(fixture.first.sent).toHaveLength(sentBefore);
    expect((await h.api(owner, 'POST', `/api/v1/reactions/${added.json.id}/retry`)).status).toBe(
      409,
    );
    fixture.first.end();
  });
});

describe('a retired session', () => {
  test('refuses add, remove and retry with the code sessionRetired and its reason, and stores nothing new', async () => {
    const fixture = await newSession();
    const added = await react(fixture, '👍');
    const { sequelize } = await import('../database/models');
    await sequelize.query(`UPDATE "sessions" SET "retired" = true WHERE "id" = $1`, {
      bind: [fixture.sessionId],
    });
    const reason = "This session is retired. A reaction can't reach it.";
    const refusals = [
      await react(fixture, '🎉'),
      await h.api(owner, 'DELETE', `/api/v1/reactions/${added.json.id}`),
      await h.api(owner, 'POST', `/api/v1/reactions/${added.json.id}/retry`),
    ];
    for (const refusal of refusals) {
      expect([refusal.status, refusal.json.code, refusal.json.error]).toEqual([
        409,
        'sessionRetired',
        reason,
      ]);
    }
    const rows = await listed(fixture);
    expect(rows).toHaveLength(1);
    expect(rows[0].removedAt).toBeNull();
    expect(fixture.first.sent).toHaveLength(1);
    fixture.first.end();
  });
});
