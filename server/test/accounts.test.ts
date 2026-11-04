import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import * as v from 'valibot';
import { AccountViewSchema } from '../../shared/validation/Account';
import { ErrorResponseSchema } from '../../shared/validation/ErrorResponse';
import { startHarness, TEST_CLAUDE_TOKEN } from './harness';
import type { ApiResponse, Harness } from './harness';

/*
 * Claude accounts and their tokens (transport/http/accounts.ts, modules/secrets/accounts.ts), which
 * account a session's turn runs on (modules/sessions/account.ts) and the pin that picks one
 * (modules/sessions/sessionAccount.ts), through the real HTTP layer and a real database. The
 * one-default rule, the delete refusals, the resolution order and the pin's authz are High tier
 * (data integrity, money, authz) and get their edges; the edit flow, the pushes, removing a token
 * and the token Test are one Medium-tier test each. A token never shown is checked on the raw text
 * of each answer and push, never on a parsed view (a schema that strips unknown keys would hide
 * one). Run with the compose stack up: see harness.ts.
 *
 * The token Test runs a real turn through the SDK's query(); here that one export is a fake CLI
 * that streams what `testStream` holds and records the options it was started with, the way
 * run-watch.test.ts fakes startup(). What the result means is read by the real modelTestResult
 * (its cases are in modules/secrets/modelCheck.test.ts); the sandboxed spawn it is handed is the
 * real one, and is not started.
 */

let h: Harness;
let accountForNewSession: typeof import('../modules/sessions/account').accountForNewSession;
let accountForTurn: typeof import('../modules/sessions/account').accountForTurn;
let readSecret: typeof import('../modules/secrets/store').readSecret;
const api = '/api/v1';

let testStream: Array<Record<string, unknown>> = [];
let testOptions: Record<string, unknown> | null = null;
// when set, the fake CLI waits for it before it streams, so a Test stays in flight
let testGate: Promise<void> | null = null;
// called as the fake CLI is started
let onTestStart: () => void = () => undefined;

const fakeQuery = (args: { options: Record<string, unknown> }): unknown => {
  testOptions = args.options;
  onTestStart();
  const messages = testStream;
  const gate = testGate;
  return Object.assign(
    (async function* () {
      await gate;
      for (const message of messages) yield message;
    })(),
    { close: () => undefined },
  );
};

beforeAll(async () => {
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({ ...sdk, query: fakeQuery }));
  h = await startHarness();
  ({ accountForNewSession, accountForTurn } = await import('../modules/sessions/account'));
  ({ readSecret } = await import('../modules/secrets/store'));
});

afterAll(async () => {
  await h.stop();
});

type View = v.InferOutput<typeof AccountViewSchema>;
const view = (res: ApiResponse): View => v.parse(AccountViewSchema, res.json);

const create = async (
  user: number,
  body: { name: string; token?: string; makeDefault?: boolean },
): Promise<View> => {
  const res = await h.api(user, 'POST', `${api}/accounts`, body);
  expect(res.status).toBe(201);
  if (body.token !== undefined) expect(res.text).not.toContain(body.token);
  return view(res);
};

const defaults = async (user: number): Promise<Array<string>> =>
  ((await h.api(user, 'GET', `${api}/accounts`)).json as Array<View>)
    .filter(({ isDefault }) => isDefault)
    .map(({ name }) => name);

describe('editing accounts', () => {
  // Medium tier (the endpoint flow). Bug caught: the first account not made the default; a token
  // not sealed, not readable by the hub, shown in an answer or a push, or kept with the line break
  // it was pasted with (a broken Authorization header); a rename that leaves the token under the old
  // name; a replaced token keeping the old token's plan limits; a project set that adds without
  // removing, or whose moved projects are not pushed; the log missing a step.
  test('create, add a token, rename, assign projects, and move one project', async () => {
    const user = await h.newUser();
    const client = h.connect(user);
    await client.opened;
    const first = await create(user, { name: 'Claude · Personal' });
    expect([first.isDefault, first.status, first.token]).toEqual([true, 'needsToken', null]);
    const work = await create(user, { name: 'Claude · Work', token: 'sk-ant-oat01-work' });
    expect([work.isDefault, work.status, work.token?.name]).toEqual([
      false,
      'ready',
      'Claude · Work',
    ]);

    const path = `${api}/accounts/${first.id}`;
    const patched = await h.api(user, 'PATCH', path, {
      name: 'Personal',
      token: ' sk-ant-oat01-mine\n',
    });
    expect(patched.text).not.toContain('sk-ant-oat01-mine');
    const named = view(patched);
    expect([named.name, named.status, named.token?.name]).toEqual([
      'Personal',
      'ready',
      'Personal',
    ]);
    expect(await readSecret(user, named.token?.id ?? 0)).toBe('sk-ant-oat01-mine');
    const { default: Account } = await import('../database/models/Account');
    await Account.update(
      {
        planLimits: { fiveHour: null, sevenDay: { percent: 34, resetsAt: null }, measuredAt: 'x' },
      },
      { where: { id: first.id } },
    );
    await h.api(user, 'PATCH', path, { token: 'sk-ant-oat01-renewed' });
    expect((await Account.findByPk(first.id))?.planLimits).toBeNull();

    const [storefront, game, docs] = [
      await h.newProject(user, 'Storefront'),
      await h.newProject(user, 'Game'),
      await h.newProject(user, 'Docs'),
    ];
    const workPath = `${api}/accounts/${work.id}`;
    expect(
      view(await h.api(user, 'PATCH', workPath, { projectIds: [storefront, game] })).projectIds,
    ).toEqual([storefront, game]);
    expect(view(await h.api(user, 'PATCH', workPath, { projectIds: [game] })).projectIds).toEqual([
      game,
    ]);
    const pushed = await client.next(
      (m) =>
        m.type === 'rowUpdated' &&
        m.kind === 'project' &&
        m.row.id === storefront &&
        m.row.accountId === null,
    );
    expect(pushed.row.name).toBe('Storefront');
    const moved = await h.api(user, 'PUT', `${api}/projects/${docs}/account`, {
      accountId: work.id,
    });
    expect([moved.status, moved.json.accountId]).toEqual([200, work.id]);
    // every write pushes the account's whole view (token view included, never its value): the
    // rename and token, then the project moved on
    const renamed = await client.next(
      (m) =>
        m.type === 'rowUpdated' &&
        m.kind === 'account' &&
        m.row.id === first.id &&
        m.row.name === 'Personal' &&
        m.row.token !== null,
    );
    expect(renamed.row.status).toBe('ready');
    const joined = await client.next(
      (m) =>
        m.type === 'rowUpdated' &&
        m.kind === 'account' &&
        m.row.id === work.id &&
        m.row.projectIds.includes(docs),
    );
    expect(joined.row.projectIds).toEqual([game, docs]);
    await client.close();
    for (const token of ['sk-ant-oat01-work', 'sk-ant-oat01-mine', 'sk-ant-oat01-renewed']) {
      expect(JSON.stringify(client.received)).not.toContain(token);
    }

    const log = (await h.api(user, 'GET', `${api}/secrets/events?kind=model`)).json.events;
    expect(
      log.map((e: { action: string; name: string; projectId: number | null }) => [
        e.action,
        e.name,
        e.projectId,
      ]),
    ).toEqual([
      ['assigned', 'Claude · Work', docs],
      ['unassigned', 'Claude · Work', storefront],
      ['assigned', 'Claude · Work', game],
      ['assigned', 'Claude · Work', storefront],
      ['replaced', 'Personal', null],
      ['created', 'Personal', null],
      ['renamed', 'Personal', null],
      ['created', 'Claude · Work', null],
      ['created', 'Claude · Personal', null],
    ]);
  });
});

describe("an account's project set and its updatedAt", () => {
  // Bug caught: moving projects on or off an account leaving its updatedAt as it was, so a client
  // that orders pushed account rows by updatedAt drops the newer one as stale. Tier: Medium.
  test('moves on every change to the set, for both accounts a project moves between', async () => {
    const user = await h.newUser();
    const one = view(await h.api(user, 'POST', `${api}/accounts`, { name: 'Claude · One' }));
    const two = view(await h.api(user, 'POST', `${api}/accounts`, { name: 'Claude · Two' }));
    const project = await h.newProject(user, 'Moved');
    const { default: Account } = await import('../database/models/Account');
    // backdate both, so a change shows without waiting on the clock
    await Account.update(
      { updatedAt: new Date('2026-01-01T00:00:00Z') },
      { where: { userId: user }, silent: true },
    );
    const set = view(
      await h.api(user, 'PATCH', `${api}/accounts/${one.id}`, { projectIds: [project] }),
    );
    expect(Date.parse(set.updatedAt)).toBeGreaterThan(Date.parse('2026-01-01T00:00:00Z'));
    await Account.update(
      { updatedAt: new Date('2026-01-01T00:00:00Z') },
      { where: { userId: user }, silent: true },
    );
    await h.api(user, 'PUT', `${api}/projects/${project}/account`, { accountId: two.id });
    const after = await Account.findAll({ where: { userId: user }, order: [['id', 'ASC']] });
    expect(
      after.map((row) => row.updatedAt.getTime() > Date.parse('2026-01-01T00:00:00Z')),
    ).toEqual([true, true]);
  });
});

describe('the default account', () => {
  // High tier (data integrity). Bug caught: a flip that leaves two defaults or none, at any moment
  // or under concurrent requests (the per-user lock and the one-default index); makeDefault on a
  // new account not taking the default; makeDefault false accepted as a way to have none.
  test('stays exactly one, however the flips race', async () => {
    const user = await h.newUser();
    const a = await create(user, { name: 'A' });
    const b = await create(user, { name: 'B', makeDefault: true });
    const c = await create(user, { name: 'C' });
    expect(await defaults(user)).toEqual(['B']);
    const flips = await Promise.all(
      [a, c, b, a, c, b, a, c].map(async ({ id }) =>
        h.api(user, 'PATCH', `${api}/accounts/${id}`, { makeDefault: true }),
      ),
    );
    expect(flips.map(({ status }) => status)).toEqual(Array.from({ length: 8 }, () => 200));
    expect(await defaults(user)).toHaveLength(1);
    expect(
      (await h.api(user, 'PATCH', `${api}/accounts/${a.id}`, { makeDefault: false })).status,
    ).toBe(400);
  });
});

describe('deleting an account', () => {
  // High tier (data integrity). Bug caught: a delete allowed that would leave the other accounts
  // with no default, silently move a project onto the default (its key's SET NULL), or cascade
  // away sessions with their transcripts and usage (running or not), or the usage of a session
  // that has since moved to another account; a refusal without its reasons; an allowed delete
  // that keeps its token or writes no line, or takes a session pinned to it instead of the pin.
  test('is refused with every reason, and an unused account goes with its token', async () => {
    const user = await h.newUser();
    const main = await create(user, { name: 'Main' });
    const spare = await create(user, { name: 'Spare', token: 'sk-spare' });
    const busy = await create(user, { name: 'Busy' });
    const left = await create(user, { name: 'Left' });
    const projectId = await h.newProject(user, 'Storefront');
    await h.api(user, 'PUT', `${api}/projects/${projectId}/account`, { accountId: busy.id });
    const { default: Session } = await import('../database/models/Session');
    const { default: Run } = await import('../database/models/Run');
    const { default: Usage } = await import('../database/models/Usage');
    const sessionId = crypto.randomUUID();
    await Session.create({ id: sessionId, accountId: busy.id, userId: user });
    // ran a turn on Left, then its next turn ran on Main: only its usage names Left
    const movedId = crypto.randomUUID();
    await Session.create({ id: movedId, accountId: main.id, userId: user });
    await Usage.create({
      accountId: left.id,
      sessionId: movedId,
      model: 'haiku',
      resultUuid: crypto.randomUUID(),
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costMicros: 7,
      thinkingTokens: 0,
      webSearchRequests: 0,
      durationMs: 1,
      durationApiMs: 1,
      numTurns: 1,
      isError: false,
    });
    const pinnedId = crypto.randomUUID();
    await Session.create({
      id: pinnedId,
      accountId: main.id,
      userId: user,
      pinnedAccountId: spare.id,
    });
    await Run.create({
      runId: crypto.randomUUID(),
      sessionId,
      userId: user,
      startedAt: new Date(),
    });

    const reasonsOf = async (id: number): Promise<[number, Array<string> | undefined]> => {
      const res = await h.api(user, 'DELETE', `${api}/accounts/${id}`);
      return [
        res.status,
        res.status === 409 ? v.parse(ErrorResponseSchema, res.json).reasons : undefined,
      ];
    };
    expect(await reasonsOf(main.id)).toEqual([
      409,
      [
        'It is the default. Make another account the default first.',
        '2 sessions ran on it, and deleting it would delete those sessions with their transcripts and usage.',
      ],
    ]);
    expect(await reasonsOf(busy.id)).toEqual([
      409,
      [
        'Storefront runs on it. Move it to another account first.',
        '1 session is running on it.',
        '1 session ran on it, and deleting it would delete that session with its transcripts and usage.',
      ],
    ]);
    expect(await reasonsOf(left.id)).toEqual([
      409,
      [
        '1 session ran on it before moving to another account, and deleting it would delete what that session spent on it.',
      ],
    ]);
    expect(await reasonsOf(spare.id)).toEqual([204, undefined]);
    const pinned = await Session.findByPk(pinnedId);
    expect([pinned?.pinnedAccountId, pinned?.accountId]).toEqual([null, main.id]);
    expect(
      await readSecret(user, spare.token?.id ?? 0).catch((error: Error) => error.message),
    ).toBe('No such secret');
    const [last] = (await h.api(user, 'GET', `${api}/secrets/events?limit=1`)).json.events;
    expect([last.action, last.name]).toEqual(['deleted', 'Spare']);

    const alone = await h.newUser();
    const only = await create(alone, { name: 'Only' });
    expect((await h.api(alone, 'DELETE', `${api}/accounts/${only.id}`)).status).toBe(204);
  });
});

describe("removing an account's token", () => {
  // Medium tier (the endpoint). Bug caught: the token left in the store (still readable, still
  // scrubbing), the account deleted with it, or kept showing 'ready'; a removal refused because the
  // account is the default, runs a project or has a session; the sessions on it not pushed; no
  // 'deleted' line; the next turn on it started with no token instead of refused with what to do;
  // an account with no token answered as if one was removed.
  test('deletes the token, keeps the account, and the next turn asks for a token', async () => {
    const user = await h.newUser();
    const account = await create(user, { name: 'Main', token: 'sk-ant-oat01-removed' });
    const projectId = await h.newProject(user, 'Shop');
    await h.api(user, 'PUT', `${api}/projects/${projectId}/account`, { accountId: account.id });
    const session = await newSession(user, account.id, { projectId });
    const client = h.connect(user);
    await client.opened;
    try {
      const res = await h.api(user, 'DELETE', `${api}/accounts/${account.id}/token`);
      expect(res.status).toBe(200);
      const removed = view(res);
      expect([removed.id, removed.status, removed.token, removed.isDefault]).toEqual([
        account.id,
        'needsToken',
        null,
        true,
      ]);
      await client.next(
        (m) => m.type === 'rowUpdated' && m.kind === 'session' && m.row.id === session,
      );
    } finally {
      await client.close();
    }
    const listed = (await h.api(user, 'GET', `${api}/accounts`)).json as Array<View>;
    expect(listed.map(({ id, status }) => [id, status])).toEqual([[account.id, 'needsToken']]);
    expect(
      await readSecret(user, account.token?.id ?? 0).catch((error: Error) => error.message),
    ).toBe('No such secret');
    const [last] = (await h.api(user, 'GET', `${api}/secrets/events?limit=1`)).json.events;
    expect([last.action, last.kind, last.name]).toEqual(['deleted', 'model', 'Main']);
    await expect(accountForTurn(user, session)).rejects.toThrow(
      'The Claude account "Main" has no token yet. Add its token in Settings › Secrets.',
    );

    const again = await h.api(user, 'DELETE', `${api}/accounts/${account.id}/token`);
    expect([again.status, v.parse(ErrorResponseSchema, again.json).reasons]).toEqual([
      409,
      ['Main has no token to remove.'],
    ]);
  });
});

describe("another user's accounts", () => {
  // High tier (authz), one negative per resource type. Bug caught: user B renaming, re-tokening,
  // removing the token of, defaulting or deleting A's account, putting A's project on B's account
  // or B's project on A's.
  test("are untouchable, and projects only move between their own user's accounts", async () => {
    const owner = await h.newUser();
    const stranger = await h.newUser();
    const theirs = await create(owner, { name: 'Theirs' });
    const tokened = await create(owner, { name: 'Tokened', token: 'sk-ant-oat01-theirs' });
    const mine = await create(stranger, { name: 'Mine' });
    const ownerProject = await h.newProject(owner, 'Owned');
    const strangerProject = await h.newProject(stranger, 'Mine too');
    const tries = [
      await h.api(stranger, 'PATCH', `${api}/accounts/${theirs.id}`, { token: 'sk-planted' }),
      await h.api(stranger, 'PATCH', `${api}/accounts/${theirs.id}`, { makeDefault: true }),
      await h.api(stranger, 'DELETE', `${api}/accounts/${theirs.id}`),
      await h.api(stranger, 'DELETE', `${api}/accounts/${tokened.id}/token`),
      await h.api(stranger, 'PATCH', `${api}/accounts/${mine.id}`, { projectIds: [ownerProject] }),
      await h.api(stranger, 'PUT', `${api}/projects/${ownerProject}/account`, {
        accountId: mine.id,
      }),
      await h.api(stranger, 'PUT', `${api}/projects/${strangerProject}/account`, {
        accountId: theirs.id,
      }),
    ];
    expect(tries.map(({ status }) => status)).toEqual([404, 404, 404, 404, 404, 404, 404]);
    expect(
      (await h.api(owner, 'GET', `${api}/accounts`)).json.map((a: View) => [a.name, a.status]),
    ).toEqual([
      ['Theirs', 'needsToken'],
      ['Tokened', 'ready'],
    ]);
    expect((await h.api(stranger, 'GET', `${api}/accounts`)).json.map((a: View) => a.name)).toEqual(
      ['Mine'],
    );
  });
});

// A session row as the hub keeps one, on the user's account `ran` for its latest turn.
const newSession = async (
  user: number,
  ran: number,
  fields: { projectId?: number; parentSessionId?: string; pinnedAccountId?: number } = {},
): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const id = crypto.randomUUID();
  await Session.create({
    id,
    accountId: ran,
    userId: user,
    projectId: fields.projectId ?? null,
    noProject: fields.projectId === undefined,
    parentSessionId: fields.parentSessionId ?? null,
    pinnedAccountId: fields.pinnedAccountId ?? null,
  });
  return id;
};

describe('which account a turn runs on', () => {
  /*
   * High tier (money: the account billed, and the account's token handed to the agent). Bug
   * caught, one per case: a session's own pin ignored; an ancestor's pin losing to the session's
   * own project, so a child dispatched or consulted into another project leaves its tree's account;
   * a child's own pin losing to an ancestor's; the walk stopping at the parent instead of the
   * nearest pin; a project's account ignored; the default not taken when nothing else decides, with
   * or without a project. Each row is checked twice, through GET /sessions (the one recursive query
   * the list reads) and through the turn's own resolution with its token, so the view and the turn
   * can never disagree. Seven cases where High tier gets about eight per unit: one per rung of the
   * five-rung rule plus the two ways the tree overrides a project, and nothing more.
   */
  const w = {
    user: 0,
    def: 0,
    project: 0,
    pinA: 0,
    pinB: 0,
    sessions: {} as Record<string, string>,
  };
  const tokenOf: Record<number, string> = {};

  beforeAll(async () => {
    w.user = await h.newUser();
    const made = async (name: string, makeDefault = false): Promise<number> => {
      const token = `sk-ant-oat01-${name}-${crypto.randomUUID()}`;
      const account = await create(w.user, { name, token, makeDefault });
      tokenOf[account.id] = token;
      return account.id;
    };
    const oldest = await made('Oldest');
    w.def = await made('Default', true);
    w.project = await made('Project');
    w.pinA = await made('Pin A');
    w.pinB = await made('Pin B');
    const assigned = await h.newProject(w.user, 'Assigned');
    const plain = await h.newProject(w.user, 'Plain');
    await h.api(w.user, 'PUT', `${api}/projects/${assigned}/account`, { accountId: w.project });
    const at = async (name: string, fields: Parameters<typeof newSession>[2]): Promise<string> => {
      w.sessions[name] = await newSession(w.user, oldest, fields);
      return w.sessions[name] ?? '';
    };
    const root = await at('root', { projectId: plain, pinnedAccountId: w.pinA });
    const child = await at('child', { projectId: assigned, parentSessionId: root });
    const grandchild = await at('grandchild', {
      projectId: assigned,
      parentSessionId: child,
      pinnedAccountId: w.pinB,
    });
    await at('great', { projectId: plain, parentSessionId: grandchild });
    await at('lone', { projectId: assigned });
    await at('plain', { projectId: plain });
    await at('none', {});
  });

  test.each([
    ['its own pin', 'root', 'pinA', 'pinned'],
    ["an ancestor's pin, over its own project's account", 'child', 'pinA', 'inherited'],
    ["its own pin, over an ancestor's", 'grandchild', 'pinB', 'pinned'],
    ['the nearest pin above it', 'great', 'pinB', 'inherited'],
    ["its project's account", 'lone', 'project', 'project'],
    ['the default, for a project with no account', 'plain', 'def', 'default'],
    ['the default, for a session with no project', 'none', 'def', 'default'],
  ] as const)('is %s', async (_case, session, account, source) => {
    const id = w.sessions[session] ?? '';
    const expected = w[account];
    const listed = (await h.api(w.user, 'GET', `${api}/sessions`)).json as Array<{
      id: string;
      accountId: number;
      accountName: string;
      accountSource: string;
    }>;
    const row = listed.find((one) => one.id === id);
    expect([row?.accountId, row?.accountSource]).toEqual([expected, source]);
    expect(await accountForTurn(w.user, id)).toEqual({
      accountId: expected,
      token: tokenOf[expected] ?? '',
    });
  });

  // Bug caught: a new session started on its project's account when its parent's tree is pinned
  // (a dispatched or consulted child leaving its dispatcher's account), or on the default when its
  // project has one.
  test("a new session starts on its parent's tree, else its project's account", async () => {
    const { default: Session } = await import('../database/models/Session');
    const child = await Session.findByPk(w.sessions['child']);
    const projectId = child?.projectId ?? null;
    expect([
      await accountForNewSession(w.user, { parentSessionId: child?.id ?? null, projectId }),
      await accountForNewSession(w.user, { parentSessionId: null, projectId }),
    ]).toEqual([w.pinA, w.project]);
  });

  // Bug caught: no fallback when the default flag is missing; no clear error for a user with no
  // account, or one whose account has no token (a turn started with an empty credential instead).
  test('falls back to the oldest, and refuses no account and an account with no token', async () => {
    const user = await h.newUser();
    const oldest = await h.newAccount(user);
    await h.newAccount(user);
    const { default: Account } = await import('../database/models/Account');
    await Account.update({ isDefault: false }, { where: { userId: user } });
    const session = await newSession(user, oldest);
    expect(await accountForTurn(user, session)).toEqual({
      accountId: oldest,
      token: TEST_CLAUDE_TOKEN,
    });

    const empty = await h.newUser();
    await expect(accountForTurn(empty, crypto.randomUUID())).rejects.toThrow(
      'You have no Claude account set up. Add one in Settings › Secrets.',
    );
    const bare = await create(empty, { name: 'Bare' });
    await expect(accountForTurn(empty, await newSession(empty, bare.id))).rejects.toThrow(
      'The Claude account "Bare" has no token yet. Add its token in Settings › Secrets.',
    );
  });
});

describe('pinning a session to an account', () => {
  // High tier (authz), one negative per resource type. Bug caught: a user pinning another user's
  // session, or their own session to another user's account (the turn would then run on, and
  // bill, someone else's token); a malformed body taken as "no pin".
  test("refuses another user's session and another user's account", async () => {
    const owner = await h.newUser();
    const stranger = await h.newUser();
    const ownerAccount = await h.newAccount(owner);
    const strangerAccount = await h.newAccount(stranger);
    const session = await newSession(owner, ownerAccount);
    const path = `${api}/sessions/${session}/account`;
    const tries = [
      await h.api(stranger, 'PATCH', path, { accountId: strangerAccount }),
      await h.api(owner, 'PATCH', path, { accountId: strangerAccount }),
      await h.api(owner, 'PATCH', path, { accountId: 'x' }),
      await h.api(owner, 'PATCH', path, {}),
    ];
    expect(tries.map(({ status }) => status)).toEqual([404, 404, 400, 400]);
    expect(tries[1]?.json.error).toBe('No such account');
    const { default: Session } = await import('../database/models/Session');
    expect((await Session.findByPk(session))?.pinnedAccountId).toBeNull();
  });

  // Medium tier (the endpoint, and the pushes of every change that moves a session's account).
  // Bug caught: the pin's answer or a child's pushed row not showing the account the next turn
  // runs on; a project's account change, a new default or an unpin not pushed to the sessions it
  // moved, so an open page shows an account the next turn will not use.
  test('answers the view, and every change that moves a session pushes its row', async () => {
    const user = await h.newUser();
    const first = await h.newAccount(user);
    const second = await h.newAccount(user);
    const projectId = await h.newProject(user, 'Shop');
    const parent = await newSession(user, first, { projectId });
    const child = await newSession(user, first, { projectId, parentSessionId: parent });
    const client = h.connect(user);
    await client.opened;
    const pushed = async (id: string, accountId: number, source: string): Promise<void> => {
      await client.next(
        (m) =>
          m.type === 'rowUpdated' &&
          m.kind === 'session' &&
          m.row.id === id &&
          m.row.accountId === accountId &&
          m.row.accountSource === source,
      );
    };
    try {
      const pinned = await h.api(user, 'PATCH', `${api}/sessions/${parent}/account`, {
        accountId: second,
      });
      expect(pinned.json).toMatchObject({
        id: parent,
        pinnedAccountId: second,
        accountId: second,
        accountSource: 'pinned',
      });
      await pushed(child, second, 'inherited');

      await h.api(user, 'PATCH', `${api}/sessions/${parent}/account`, { accountId: null });
      await pushed(child, first, 'default');
      await h.api(user, 'PATCH', `${api}/accounts/${second}`, { makeDefault: true });
      await pushed(child, second, 'default');
      await h.api(user, 'PUT', `${api}/projects/${projectId}/account`, { accountId: first });
      await pushed(parent, first, 'project');
    } finally {
      await client.close();
    }
  });
});

describe("an account's token Test", () => {
  const success = { type: 'result', subtype: 'success', is_error: false, result: 'ok' };

  // Medium tier (the endpoint). Bug caught: the result not stored on the token or its time not
  // set, no 'tested' line, the account's view not answered or carrying the token, the turn started
  // without the sandbox or with the token in its environment, another user's account tested, an
  // account with no token sent an empty credential, or a second Test started while one runs (each a
  // sandboxed CLI of up to a minute), or the guard never released once the first ends.
  test('records the result on the token, and refuses what it cannot test', async () => {
    const user = await h.newUser();
    const account = await create(user, { name: 'Tested', token: 'sk-ant-oat01-tested' });
    testStream = [success];
    let release: () => void = () => undefined;
    testGate = new Promise((resolve) => {
      release = resolve;
    });
    const path = `${api}/accounts/${account.id}/test`;
    const started = new Promise<void>((resolve) => {
      onTestStart = resolve;
    });
    const first = h.api(user, 'POST', path);
    await started;
    onTestStart = () => undefined;
    const second = await h.api(user, 'POST', path);
    expect([second.status, second.json.error]).toEqual([
      409,
      "A Test of Tested's token is already running. Wait for its result.",
    ]);
    testGate = null;
    release();
    const res = await first;
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('sk-ant-oat01-tested');
    const tested = view(res);
    expect([tested.id, tested.token?.testResult, typeof tested.token?.testedAt]).toEqual([
      account.id,
      'accepted',
      'string',
    ]);
    expect(typeof testOptions?.['spawnClaudeCodeProcess']).toBe('function');
    expect(JSON.stringify(testOptions?.['env'])).not.toContain('sk-ant-oat01-tested');
    const [last] = (await h.api(user, 'GET', `${api}/secrets/events?limit=1`)).json.events;
    expect([last.action, last.kind, last.name]).toEqual(['tested', 'model', 'Tested']);

    testStream = [{ type: 'assistant', error: 'authentication_failed', message: {} }];
    expect(
      view(await h.api(user, 'POST', `${api}/accounts/${account.id}/test`)).token?.testResult,
    ).toBe('refused');

    const stranger = await h.newUser();
    const bare = await create(user, { name: 'Untokened' });
    expect([
      (await h.api(stranger, 'POST', `${api}/accounts/${account.id}/test`)).status,
      (await h.api(user, 'POST', `${api}/accounts/${bare.id}/test`)).status,
    ]).toEqual([404, 409]);
  });
});
