import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { startTurn } from '../modules/claude/execute';
import { nameSession, parseTitle } from '../modules/sessions/sessionNamer';
import { sessionTitle } from '../modules/sessions/newSession';
import type { SessionTitleModel, TitleAnswer } from '../modules/sessions/sessionTitleModel';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * Session naming (modules/sessions/sessionNamer.ts, the autoNameSessions setting), through the
 * real app, websocket and database with the agent runner and the Haiku call replaced by stubs: no
 * model runs. The one end-to-end test (Medium tier) starts a session over the socket and sees its
 * new title pushed; the others call nameSession on a session that exists, so they await its end
 * instead of waiting for a background task. parseTitle is a validator of untrusted model output
 * (High tier), tested as a table.
 */

let h: Harness;

// Which fake the harness's title-model seam runs: set by each test.
let titleWith: SessionTitleModel['title'] = async () =>
  Promise.reject(new Error('no titleModel set'));
const titleCalls: Array<string> = [];
const seamTitleModel: SessionTitleModel = {
  model: 'fake-titleModel',
  timeoutMs: 1000,
  title: async (message, signal, token) => {
    titleCalls.push(message);
    return titleWith(message, signal, token);
  },
};

const answering = (text: string): TitleAnswer => ({
  text,
  model: 'fake-titleModel',
  usage: {
    inputTokens: 10,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 3,
    estimatedUsd: 0.0001,
  },
});

// A turn that ends at once, with the session's id on its events.
const stubRunner: typeof startTurn = (_prompt, session, _options, { emit, openingId }) => {
  if (openingId !== undefined) {
    emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
  }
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

beforeAll(async () => {
  h = await startHarness({ runner: stubRunner, titleModel: seamTitleModel });
});

afterAll(async () => {
  await h.stop();
});

const FIRST_MESSAGE = 'The login page redirects me back to the login page after I sign in';
const FIRST_TITLE = sessionTitle(FIRST_MESSAGE);

interface Owner {
  user: number;
  agentId: number;
  socket: SocketClient;
}

const setUpOwner = async (autoName: boolean): Promise<Owner> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const agentId = await h.newAgent(user, { name: 'Writer', tools: ['Read'] });
  // one hub-wide setting, so every owner sets it, on or off, before starting a session
  await h.api(user, 'PATCH', '/api/v1/settings', { autoNameSessions: autoName });
  const socket = h.connect(user);
  await socket.opened;
  return { user, agentId, socket };
};

// The owner's first message over the socket, as the chat sends it; answers the new session's id.
const startSession = async ({ agentId, socket }: Owner): Promise<string> => {
  const sentAt = Date.now();
  socket.send({ type: 'send', agentId, text: FIRST_MESSAGE });
  const ended = await socket
    .next((m) => m.type === 'turnEnd')
    .catch((error: unknown) => {
      throw new Error(
        `the first message's turn did not end ${Date.now() - sentAt} ms after it was sent, on a socket in readyState ${socket.socket.readyState}: ${String(error)}`,
        { cause: error },
      );
    });
  return ended.sessionId as string;
};

const titleOf = async (user: number, sessionId: string): Promise<string> =>
  (await h.api(user, 'GET', `/api/v1/sessions/${sessionId}`)).json.title as string;

const callRows = async (sessionId: string): Promise<Array<Record<string, unknown>>> => {
  const { sequelize } = await import('../database/models');
  const [rows] = await sequelize.query(
    `SELECT "purpose", "outcome", "model", "inputTokens", "outputTokens" FROM "modelCalls"
      WHERE "sessionId" = $1`,
    { bind: [sessionId] },
  );
  return rows as Array<Record<string, unknown>>;
};

const namingInput = (owner: Owner, sessionId: string) => ({
  userId: owner.user,
  agentId: owner.agentId,
  sessionId,
  originalTitle: FIRST_TITLE,
  text: FIRST_MESSAGE,
});

// Bug caught: a Haiku call (usage on the owner's subscription) made with the setting off, which is
// the default. Medium tier (a user flow behind a paid switch): a session started with the setting
// off keeps its first-message title and makes no call and no usage row.
test('with the setting off, no title call is made and the title stays the first message', async () => {
  const owner = await setUpOwner(false);
  titleWith = async () => Promise.resolve(answering('Login redirect loop'));
  const before = titleCalls.length;
  const sessionId = await startSession(owner);
  // the namer runs in the background after the start: give it the time it would need
  await Bun.sleep(50);
  expect(titleCalls.length).toBe(before);
  expect(await titleOf(owner.user, sessionId)).toBe(FIRST_TITLE);
  expect(await callRows(sessionId)).toEqual([]);
  await owner.socket.close();
});

// Bug caught: the new title never written, written to the wrong session, not pushed to open
// clients (the sidebar would need a reload), or no usage row. Medium tier (the exit check's flow):
// a started session gets a 1 to 5 word title, pushed as its fresh row, with a usage row.
test('with the setting on, a started session gets a complete title pushed to the client and a usage row', async () => {
  const owner = await setUpOwner(true);
  titleWith = async () => Promise.resolve(answering('"Fix the login redirect bug now please."'));
  const sessionId = await startSession(owner);
  const pushed = await owner.socket.next(
    (m) =>
      m.type === 'rowUpdated' &&
      m.kind === 'session' &&
      m.row?.id === sessionId &&
      m.row.title !== FIRST_TITLE,
  );
  expect(pushed.row.title).toBe('Fix the login redirect bug now please');
  expect(titleCalls.at(-1)).toBe(FIRST_MESSAGE);
  expect(await titleOf(owner.user, sessionId)).toBe('Fix the login redirect bug now please');
  expect(await callRows(sessionId)).toEqual([
    {
      purpose: 'session-title',
      outcome: 'ok',
      model: 'fake-titleModel',
      inputTokens: 10,
      outputTokens: 3,
    },
  ]);
  await owner.socket.close();
});

// Bug caught: a dispatched session the session list shows as a row (the top of its project, such as
// the Mechanic in AI Hub) keeping its brief's first words, and one buried in a tree being named and
// spending usage. Medium tier (a user flow behind a paid switch): the rule the list is drawn by
// decides, over the owner's own session, dispatched tops of two projects, one below a top, and one
// dispatched with no project.
describe('only the sessions the list shows as a row are named', () => {
  const BRIEF_TITLE = 'Carry out the brief from Tessa';
  test('the list rule decides which sessions are named', async () => {
    const owner = await setUpOwner(true);
    const [projectA, projectB] = await Promise.all([
      h.newProject(owner.user, 'Project A'),
      h.newProject(owner.user, 'Project B'),
    ]);
    const { default: Session } = await import('../database/models/Session');
    const ownerStarted = await startSession(owner);
    const accountId = (await Session.findByPk(ownerStarted))?.accountId as number;
    const made = async (
      parent: string | null,
      projectId: number | null,
      brief: string | null,
    ): Promise<string> => {
      const id = crypto.randomUUID();
      await Session.create({
        id,
        userId: owner.user,
        accountId,
        agentId: owner.agentId,
        title: BRIEF_TITLE,
        parentSessionId: parent,
        projectId,
        noProject: projectId === null,
        originalBrief: brief,
      });
      return id;
    };
    const topOfA = await made(ownerStarted, projectA, 'brief');
    const belowTopOfA = await made(topOfA, projectA, 'brief');
    const topOfBBelowA = await made(topOfA, projectB, 'brief');
    const noProject = await made(ownerStarted, null, 'brief');
    titleWith = async () => Promise.resolve(answering('Named by haiku'));
    const outcomes: Array<[string, string, string]> = [
      ['the dispatched top of project A', topOfA, 'Named by haiku'],
      ['a session below a session of its own project', belowTopOfA, BRIEF_TITLE],
      ['the dispatched top of project B under project A', topOfBBelowA, 'Named by haiku'],
      ["a dispatched session with no project, below the owner's", noProject, BRIEF_TITLE],
    ];
    for (const [, sessionId] of outcomes) {
      await nameSession(
        { ...namingInput(owner, sessionId), originalTitle: BRIEF_TITLE },
        seamTitleModel,
      );
    }
    for (const [name, sessionId, expected] of outcomes) {
      expect([name, await titleOf(owner.user, sessionId)]).toEqual([name, expected]);
    }
    await owner.socket.close();
  });
});

// Bug caught: the namer overwriting a name Chief gave while the call was out. Medium tier (the
// owner's own data): the rename made during the call wins, and nothing is pushed over it.
test('a rename made while the title call is out is kept', async () => {
  const owner = await setUpOwner(false);
  const sessionId = await startSession(owner);
  await h.api(owner.user, 'PATCH', '/api/v1/settings', { autoNameSessions: true });
  const renamedDuringCall: SessionTitleModel = {
    ...seamTitleModel,
    title: async () => {
      await h.api(owner.user, 'PATCH', `/api/v1/sessions/${sessionId}`, { title: 'My own name' });
      return answering('Login redirect loop');
    },
  };
  await nameSession(namingInput(owner, sessionId), renamedDuringCall);
  expect(await titleOf(owner.user, sessionId)).toBe('My own name');
  await owner.socket.close();
});

// Bug caught: an unusable answer or a failed call writing a bad title or losing the session's
// title; a failure that leaves no usage row. Medium tier: each way the call can fail leaves the
// first-message title and records an error or timeout row.
describe('a call that gives nothing usable keeps the first-message title', () => {
  const failures: Array<[string, SessionTitleModel['title'], number, string]> = [
    ['an empty answer', async () => Promise.resolve(answering('  "..."  \n')), 1000, 'error'],
    ['a thrown failure', async () => Promise.reject(new Error('the CLI died')), 1000, 'error'],
    ['no answer in time', async () => new Promise<TitleAnswer>(() => undefined), 20, 'timeout'],
  ];
  test.each(failures)('%s', async (_name, title, timeoutMs, outcome) => {
    const owner = await setUpOwner(false);
    const sessionId = await startSession(owner);
    await h.api(owner.user, 'PATCH', '/api/v1/settings', { autoNameSessions: true });
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await nameSession(namingInput(owner, sessionId), { ...seamTitleModel, title, timeoutMs });
      expect(await titleOf(owner.user, sessionId)).toBe(FIRST_TITLE);
      expect((await callRows(sessionId)).map((row) => row['outcome'])).toEqual([outcome]);
      if (outcome === 'error') expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
      await owner.socket.close();
    }
  });
});

// Bug caught: a title cut mid-phrase ("Removing CoS, moving Tessa to", "Fix login redirect loop and")
// by a hard 5-word cut, and a quoted, punctuated, multi-line or empty answer reaching the sidebar as
// it came. High tier (validator of untrusted model output).
describe('parseTitle', () => {
  const cases: Array<[string, string, string | null]> = [
    ['plain', 'Login redirect loop', 'Login redirect loop'],
    ['quotes and a full stop', '"Login redirect loop."', 'Login redirect loop'],
    ['curly quotes', '“Login redirect loop”', 'Login redirect loop'],
    ['markdown emphasis', '**Login redirect loop**', 'Login redirect loop'],
    ['trailing punctuation', 'Why does login loop?!', 'Why does login loop'],
    ['exactly 5 words', 'one two three four five', 'one two three four five'],
    [
      '6 complete words are kept whole',
      'Remove CoS and move Tessa today',
      'Remove CoS and move Tessa today',
    ],
    [
      'the failing shape: a 7-word answer is not cut at 5',
      'Removing CoS, moving Tessa to Mechanic role',
      'Removing CoS, moving Tessa to Mechanic role',
    ],
    ['the failing shape: ends on "and"', 'Fix login redirect loop and', 'Fix login redirect loop'],
    [
      'the failing shape: ends on "to"',
      'Removing CoS, moving Tessa to',
      'Removing CoS, moving Tessa',
    ],
    ['ends on "of"', 'Review of', 'Review'],
    ['ends on "with"', 'Pair the sessions with', 'Pair the sessions'],
    ['ends on "for"', 'Prompt for', 'Prompt'],
    ['ends on "the"', 'Rename the', 'Rename'],
    ['ends on a connective in capitals', 'Fix login AND', 'Fix login'],
    ['ends on a connective before a comma', 'Fix login, and,', 'Fix login'],
    ['several connectives in a row', 'Fix login and then to', 'Fix login'],
    ['a phrasal "in" is part of the phrase', 'Fix sign in', 'Fix sign in'],
    ['a connective inside is kept', 'Fix login and cache bug', 'Fix login and cache bug'],
    ['only a connective', 'and', null],
    ['extra whitespace', '  one   two\tthree  ', 'one two three'],
    ['first line only', 'Login loop\nThis title says the login loops.', 'Login loop'],
    ['leading blank lines', '\n\nLogin loop', 'Login loop'],
    ['only marks', '"..."', null],
    ['empty', '', null],
    ['whitespace', ' \n ', null],
  ];
  test.each(cases)('%s', (_name, answer, expected) => {
    expect(parseTitle(answer)).toBe(expected);
  });

  test('an answer longer than a title may be loses whole words, never half a word', () => {
    const word = 'x'.repeat(30);
    const long = Array.from({ length: 5 }, () => word).join(' ');
    // 30 + 1 + 30 = 61 characters fit and a third word would make 92
    expect(parseTitle(long)).toBe(`${word} ${word}`);
  });

  test('a single word longer than a title is no title', () => {
    expect(parseTitle('x'.repeat(100))).toBeNull();
  });
});
