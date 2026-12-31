import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as v from 'valibot';
import { ApiExchangesSchema } from '../../shared/validation/ApiExchanges';
import type { ApiExchanges } from '../../shared/validation/ApiExchanges';
import type { HubOps } from '../modules/claude/tools/contract';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { tempDirs } from './tempDir';

const TOOL = 'mcp__hub__api_drive';
const SANDBOX_PORT = 4321;
const AUTHORIZATION = 'Bearer sk-live-abcdef123456';
const AUTHORIZATION_SECRET = 'sk-live-abcdef123456';
const LOGIN_TOKEN = 'tok-live-9f8e7d6c5b4a';
const PASSWORD = 'hunter2hunter2';
const OWNER_SECRET = 'owner-secret-value-xyz789';

interface ToolAnswer {
  text: string;
  error: boolean;
}

interface Caller {
  sessionId: string;
  call: (input: Record<string, unknown>) => Promise<ToolAnswer>;
}

let harness: Harness;
const temp = tempDirs();
let proofRoot = '';
let userId = 0;
let projectId = 0;
let accountId = 0;
let appPort = 0;
let spyHits = 0;
let spyPort = 0;
let slowEntered: () => void = () => undefined;
let dropper: Server;
let dropperPort = 0;
const dialedPorts: Array<number> = [];
const servers: Array<{ stop: (closeActive?: boolean) => Promise<void> | void }> = [];

const dialDirect = async (port: number): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });

const useDial = async (target: (nth: number, port: number) => number | Error): Promise<void> => {
  const reach = await import('../modules/browserDriver/reach');
  let nth = 0;
  reach.useReachForTests(() => async (port) => {
    dialedPorts.push(port);
    const where = target(nth, port);
    nth += 1;
    if (where instanceof Error) throw where;
    return dialDirect(where);
  });
};

const startApp = (): void => {
  const spy = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => {
      spyHits += 1;
      return new Response('spy');
    },
  });
  spyPort = spy.port ?? 0;
  const app = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === '/ok') return Response.json({ ok: true });
      if (pathname === '/login') {
        return Response.json({ token: LOGIN_TOKEN, user: 'ada' });
      }
      if (pathname === '/echo') {
        return Response.json({
          echoedAuthorization: request.headers.get('authorization'),
          echoedBody: await request.text(),
          note: OWNER_SECRET,
          loginToken: LOGIN_TOKEN,
        });
      }
      if (pathname === '/redirect') {
        return new Response(null, {
          status: 302,
          headers: { location: `http://127.0.0.1:${spyPort}/hit` },
        });
      }
      if (pathname === '/slow') {
        slowEntered();
        await Bun.sleep(400);
        return Response.json({ slow: true });
      }
      return new Response('nothing here', { status: 404 });
    },
  });
  appPort = app.port ?? 0;
  servers.push(app, spy);
};

const startDropper = async (): Promise<void> => {
  dropper = createServer((socket) => {
    socket.destroy();
  });
  await new Promise<void>((resolve) => {
    dropper.listen(0, '127.0.0.1', resolve);
  });
  const address = dropper.address();
  dropperPort = typeof address === 'object' && address !== null ? address.port : 0;
};

const callerOf = async (
  agentTools: Array<string>,
  fields: { inProject: boolean } = { inProject: true },
): Promise<Caller> => {
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const { default: Session } = await import('../database/models/Session');
  const agentId = await harness.newAgent(userId, { name: 'Api driver', tools: agentTools });
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId,
    userId,
    agentId,
    projectId: fields.inProject ? projectId : null,
    noProject: !fields.inProject,
  });
  const limits = { toolTimeoutMs: 10_000, waitMs: 7_000 };
  const ops = opsMadeElsewhere(
    { userId, sessionId, agentId },
    limits,
    () => undefined,
    () => undefined,
  );
  const set = hubToolsFor([TOOL], ops as unknown as HubOps, limits);
  return {
    sessionId,
    call: async (input) => {
      const definition = set.tools[set.names.indexOf(TOOL)];
      if (definition === undefined) throw new Error(`no ${TOOL}`);
      const result = (await definition.handler(input, {})) as {
        content: Array<{ type: string; text?: string }>;
        isError?: boolean;
      };
      return {
        text: result.content.map(({ text }) => text ?? '').join('\n'),
        error: result.isError === true,
      };
    },
  };
};

const request = (
  caption: string,
  path: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> => ({
  caption,
  method: 'GET',
  path,
  expectedStatus: 200,
  ...fields,
});

const countArtifacts = async (): Promise<number> => {
  const { sequelize } = await import('../database/models');
  const [row] = (
    await sequelize.query(`SELECT count(*)::int AS "n" FROM "artifacts"`)
  )[0] as Array<{ n: number }>;
  return row?.n ?? 0;
};

const storedFile = async (
  answerText: string,
): Promise<{ raw: string; data: ApiExchanges; kind: string }> => {
  const artifactId = /Proof artifact ([0-9a-f-]{36})/.exec(answerText)?.[1] ?? '';
  const { getArtifact } = await import('../modules/artifacts/artifacts');
  const artifact = await getArtifact(userId, artifactId, {});
  if (!artifact.ok) throw artifact.error;
  const [frame] = artifact.value.frames;
  if (frame === undefined) throw new Error('the artifact has no frame');
  const raw = await readFile(join(proofRoot, 'media', frame.content), 'utf8');
  return { raw, data: v.parse(ApiExchangesSchema, JSON.parse(raw)), kind: frame.kind };
};

beforeAll(async () => {
  harness = await startHarness();
  proofRoot = await temp.make('api-drive-proof-');
  Bun.env['PROOF_DATA_ROOT'] = proofRoot;
  userId = await harness.newUser();
  accountId = await harness.newAccount(userId);
  projectId = await harness.newProject(userId, 'Driven app');
  startApp();
  await startDropper();
  await Promise.all([
    import('../database/models/Session'),
    import('../modules/claude/tools'),
    import('../modules/sessions/hubOpsElsewhere'),
    import('../modules/artifacts/artifacts'),
  ]);
  const { createSecret } = await import('../modules/secrets/store');
  await createSecret(userId, {
    kind: 'project',
    projectId,
    envName: 'DRIVEN_APP_KEY',
    name: 'Driven app key',
    value: OWNER_SECRET,
  });
});

afterEach(async () => {
  const reach = await import('../modules/browserDriver/reach');
  reach.useReachForTests(reach.reachOfSession);
  dialedPorts.length = 0;
  spyHits = 0;
});

afterAll(async () => {
  for (const server of servers) await server.stop(true);
  await new Promise<void>((resolve) => {
    dropper.close(() => {
      resolve();
    });
  });
  await harness.stop();
  await temp.removeAll();
});

describe('the api_drive tool of an agent that holds it', () => {
  test('High: store a hub-recorded proof with a line per request and mark pass, fail and error by the answered status alone', async () => {
    await useDial((_nth, port) => (port === SANDBOX_PORT ? appPort : new Error('wrong port')));
    const agent = await callerOf([TOOL]);
    const before = await countArtifacts();
    const answer = await agent.call({
      port: SANDBOX_PORT,
      title: 'Notes API',
      requests: [
        request('Health answers 200', '/ok'),
        request('Missing page is a 404', '/missing', { expectedStatus: 404 }),
        request('Login wrongly expected 201', '/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{"user":"ada"}',
          expectedStatus: 201,
        }),
        request('Health expected to be gone', '/ok', { expectedStatus: 410 }),
      ],
    });
    expect(answer.error).toBe(false);
    expect(answer.text).toContain('API drive: 2 of 4 passed.');
    expect(answer.text).toContain('1. PASS  Health answers 200: GET /ok, expected 200, got 200');
    expect(answer.text).toContain(
      '3. FAIL  Login wrongly expected 201: POST /login, expected 201, got 200',
    );
    expect(await countArtifacts()).toBe(before + 1);

    const stored = await storedFile(answer.text);
    expect(stored.kind).toBe('api-exchanges');
    expect(stored.data.port).toBe(SANDBOX_PORT);
    expect(stored.data.summary).toEqual({ total: 4, passed: 2, failed: 2 });
    expect(stored.data.exchanges.map(({ outcome }) => outcome)).toEqual([
      'pass',
      'pass',
      'fail',
      'fail',
    ]);
    expect(stored.data.exchanges[1]?.response?.body.text).toBe('nothing here');
    expect(stored.data.exchanges[2]?.request.body?.text).toContain('"user": "ada"');
    expect(dialedPorts).toEqual([SANDBOX_PORT, SANDBOX_PORT, SANDBOX_PORT, SANDBOX_PORT]);
  });

  test('High: record a later request the app drops as an error line that counts as a fail, and keep the earlier answers', async () => {
    await useDial((nth) => (nth === 1 ? dropperPort : appPort));
    const agent = await callerOf([TOOL]);
    const answer = await agent.call({
      port: SANDBOX_PORT,
      requests: [request('Answers', '/ok'), request('Connection dropped', '/ok')],
    });
    expect(answer.error).toBe(false);
    expect(answer.text).toContain('1 of 2 passed');
    expect(answer.text).toContain('2. ERROR  Connection dropped');
    const stored = await storedFile(answer.text);
    expect(stored.data.exchanges[1]).toMatchObject({
      outcome: 'error',
      status: null,
      response: null,
    });
    expect(stored.data.exchanges[1]?.error).toContain('closed the connection');
  });

  test.each([
    {
      name: 'an Authorization header',
      requestFields: { headers: { Authorization: AUTHORIZATION } },
      secret: AUTHORIZATION_SECRET,
    },
    {
      name: 'a password and a token in a JSON request body',
      requestFields: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ user: 'ada', password: PASSWORD, apiToken: 'req-token-0123456789' }),
      },
      secret: PASSWORD,
    },
    {
      name: 'a token in the query string',
      requestFields: { path: `/echo?access_token=${LOGIN_TOKEN}` },
      secret: LOGIN_TOKEN,
    },
    {
      name: 'a query token with a malformed percent escape (the call still records)',
      requestFields: { path: '/echo?access_token=tok-100%zz-9f8e7d6c' },
      secret: 'tok-100%zz-9f8e7d6c',
    },
    {
      name: 'an Authorization value the app echoes in a field not named like a secret',
      requestFields: { headers: { Authorization: AUTHORIZATION } },
      secret: AUTHORIZATION_SECRET,
    },
    {
      name: 'an owner secret value in a response body',
      requestFields: {},
      secret: OWNER_SECRET,
    },
    {
      name: 'a login token the app returns, shown again by a later field',
      requestFields: {},
      secret: LOGIN_TOKEN,
    },
  ])(
    'High: keep $name out of the stored proof and the tool answer',
    async ({ requestFields, secret }) => {
      await useDial(() => appPort);
      const agent = await callerOf([TOOL]);
      const answer = await agent.call({
        port: SANDBOX_PORT,
        requests: [{ ...request('Echo', '/echo'), ...requestFields }],
      });
      expect(answer.error).toBe(false);
      const stored = await storedFile(answer.text);
      expect(stored.raw).toContain('[redacted]');
      expect(stored.raw).not.toContain(secret);
      expect(answer.text).not.toContain(secret);
    },
  );

  test('High: scrub a secret that only a later request reveals from an earlier answer', async () => {
    await useDial(() => appPort);
    const agent = await callerOf([TOOL]);
    const answer = await agent.call({
      port: SANDBOX_PORT,
      requests: [
        request('Echo first', '/echo', { headers: { 'x-trace': 'plain' } }),
        request('Login second', '/login', { method: 'POST', body: '{}' }),
      ],
    });
    const stored = await storedFile(answer.text);
    expect(stored.raw).not.toContain(LOGIN_TOKEN);
    expect(stored.raw).not.toContain(OWNER_SECRET);
  });

  test('High: reach only the sandbox port given, record a redirect to another host and never follow it', async () => {
    await useDial(() => appPort);
    const agent = await callerOf([TOOL]);
    const answer = await agent.call({
      port: SANDBOX_PORT,
      requests: [request('Redirect is recorded', '/redirect', { expectedStatus: 302 })],
    });
    expect(answer.text).toContain('1 of 1 passed');
    const stored = await storedFile(answer.text);
    const location = stored.data.exchanges[0]?.response?.headers.find(
      ([name]) => name.toLowerCase() === 'location',
    );
    expect(location?.[1]).toBe(`http://127.0.0.1:${spyPort}/hit`);
    expect(spyHits).toBe(0);
    expect(dialedPorts).toEqual([SANDBOX_PORT]);
  });

  test.each([
    { name: 'a full URL', path: 'http://evil.example/x', expected: 'path' },
    { name: 'a protocol-relative URL', path: '//evil.example/x', expected: 'path' },
    { name: 'a path with a space', path: '/a b', expected: 'path' },
    { name: 'a path with a line break', path: '/a\r\nHost: evil.example', expected: 'path' },
    { name: 'a path without a leading slash', path: 'evil.example/x', expected: 'path' },
  ])(
    'High: refuse $name as a request target, dial nothing and store nothing',
    async ({ path, expected }) => {
      await useDial(() => appPort);
      const agent = await callerOf([TOOL]);
      const before = await countArtifacts();
      const answer = await agent.call({ port: SANDBOX_PORT, requests: [request('Outside', path)] });
      expect(answer.error).toBe(true);
      expect(answer.text).toContain(expected);
      expect(dialedPorts).toEqual([]);
      expect(await countArtifacts()).toBe(before);
    },
  );

  test.each(['Host', 'host', 'Connection', 'Content-Length', 'Transfer-Encoding', 'Upgrade'])(
    'High: refuse the %s header the hub sets itself, dial nothing and store nothing',
    async (header) => {
      await useDial(() => appPort);
      const agent = await callerOf([TOOL]);
      const before = await countArtifacts();
      const answer = await agent.call({
        port: SANDBOX_PORT,
        requests: [request('Spoofed', '/ok', { headers: { [header]: 'evil.example' } })],
      });
      expect(answer.error).toBe(true);
      expect(answer.text).toContain('set by the hub');
      expect(dialedPorts).toEqual([]);
      expect(await countArtifacts()).toBe(before);
    },
  );

  test('High: refuse a drive that is over a limit, and name the input that is', async () => {
    await useDial(() => appPort);
    const agent = await callerOf([TOOL]);
    const before = await countArtifacts();
    const tooMany = await agent.call({
      port: SANDBOX_PORT,
      requests: Array.from({ length: 51 }, (_value, index) => request(`R${index}`, '/ok')),
    });
    expect(tooMany.error).toBe(true);
    expect(tooMany.text).toContain('requests');
    const tooBig = await agent.call({
      port: SANDBOX_PORT,
      requests: [request('Big', '/ok', { method: 'POST', body: 'a'.repeat(100 * 1024 + 1) })],
    });
    expect(tooBig.error).toBe(true);
    expect(tooBig.text).toContain('requests.0.body');
    const badPort = await agent.call({ port: 70_000, requests: [request('Port', '/ok')] });
    expect(badPort.error).toBe(true);
    expect(dialedPorts).toEqual([]);
    expect(await countArtifacts()).toBe(before);
  });

  test('High: refuse the first request when nothing listens on the port and store no proof', async () => {
    await useDial(() => new Error(`Nothing listens on port ${SANDBOX_PORT} inside the sandbox`));
    const agent = await callerOf([TOOL]);
    const before = await countArtifacts();
    const answer = await agent.call({
      port: SANDBOX_PORT,
      requests: [request('Dead app', '/ok'), request('Second', '/ok')],
    });
    expect(answer.error).toBe(true);
    expect(answer.text).toContain('Nothing listens on port 4321');
    expect(dialedPorts).toEqual([SANDBOX_PORT]);
    expect(await countArtifacts()).toBe(before);
  });

  test('High: refuse when the session has no live sandbox run, using the real reach path', async () => {
    const reach = await import('../modules/browserDriver/reach');
    reach.useReachForTests(reach.reachOfSession);
    const agent = await callerOf([TOOL]);
    const before = await countArtifacts();
    const answer = await agent.call({ port: SANDBOX_PORT, requests: [request('No run', '/ok')] });
    expect(answer.error).toBe(true);
    expect(answer.text).toContain('no live sandbox run');
    expect(await countArtifacts()).toBe(before);
  });

  test('High: refuse a pull request link for a session with no project and say the proof was not stored', async () => {
    await useDial(() => appPort);
    const agent = await callerOf([TOOL], { inProject: false });
    const before = await countArtifacts();
    const answer = await agent.call({
      port: SANDBOX_PORT,
      prNumber: 7,
      requests: [request('Health', '/ok')],
    });
    expect(answer.error).toBe(false);
    expect(answer.text).toContain('1 of 1 passed');
    expect(answer.text).toContain('The proof was not stored');
    expect(await countArtifacts()).toBe(before);
  });

  test('High: refuse a second drive of the same session while one runs, and let the first finish', async () => {
    await useDial(() => appPort);
    const agent = await callerOf([TOOL]);
    const entered = new Promise<void>((resolve) => {
      slowEntered = resolve;
    });
    const first = agent.call({
      port: SANDBOX_PORT,
      requests: [request('Slow', '/slow')],
    });
    await entered;
    const second = await agent.call({
      port: SANDBOX_PORT,
      requests: [request('Impatient', '/ok')],
    });
    expect(second.error).toBe(true);
    expect(second.text).toContain('still running');
    const finished = await first;
    expect(finished.error).toBe(false);
    expect(finished.text).toContain('1 of 1 passed');
  });
});

describe('the api_drive tool of an agent that lost it', () => {
  test('High: refuse an agent whose grant was unticked after its run was served, and dial nothing', async () => {
    await useDial(() => appPort);
    const agent = await callerOf([]);
    const before = await countArtifacts();
    const answer = await agent.call({ port: SANDBOX_PORT, requests: [request('Health', '/ok')] });
    expect(answer.error).toBe(true);
    expect(answer.text).toContain('is no longer available to your agent');
    expect(dialedPorts).toEqual([]);
    expect(await countArtifacts()).toBe(before);
  });
});
