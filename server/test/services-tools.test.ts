import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { HubToolName } from '../../shared/validation/Claude';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { setEnv } from './envVars';
import { createFakeServers } from './fakeServiceServers';
import type { FakeServers } from './fakeServiceServers';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * services_status and services_start (claude/tools/services.ts, sessions/hubServices.ts,
 * services/projectTools.ts) called through the handler a run is served, bound to a real session of a
 * real project in a real database, with the real daemon client over a fake Engine API
 * (fakeDaemon.ts) and the service definitions' servers faked at the wire (fakeServiceServers.ts).
 *
 * High tier: which project a session reads and starts (the cross-project and cross-user negatives,
 * and the `service` field), and what an answer may hold (no password, in any state). The start's
 * contract is High tier too, as the one door every start goes through: idempotent, a stopped or a
 * failed instance started again, a failed start's scrubbed lines, and a call that cannot wait.
 * Eight tests for the two tools, and no more than two of them share a setup.
 */

const TOOLS = [
  'mcp__hub__services_status',
  'mcp__hub__services_start',
] as const satisfies ReadonlyArray<HubToolName>;

type Tool = (typeof TOOLS)[number];

let h: Harness;
let fake: FakeDaemon;
let servers: FakeServers;
let restoreEnv = (): void => undefined;
let owner = 0;
let stranger = 0;
const accounts = new Map<number, number>();
let agent = 0;
let strangerAgent = 0;

const LIMITS: HubToolLimits = { toolTimeoutMs: 10_000, waitMs: 7_000 };

interface Caller {
  sessionId: string;
  call: (
    tool: Tool,
    input?: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{ text: string; error: boolean }>;
}

// A fresh session of `user` in `projectId` (null: no project), its tools bound as a run's are.
const caller = async (
  user: number,
  agentId: number,
  projectId: number | null,
  limits: HubToolLimits = LIMITS,
): Promise<Caller> => {
  const { default: Session } = await import('../database/models/Session');
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId: accounts.get(user) ?? 0,
    userId: user,
    agentId,
    projectId,
    noProject: projectId === null,
  });
  const ops = opsMadeElsewhere({ userId: user, sessionId, agentId }, limits, () => undefined);
  const set = hubToolsFor([...TOOLS], ops as unknown as HubOps, limits);
  return {
    sessionId,
    call: async (tool, input = {}, signal) => {
      const definition = set.tools[set.names.indexOf(tool)];
      if (definition === undefined) throw new Error(`no ${tool}`);
      const result = (await definition.handler(
        input,
        signal === undefined ? {} : { signal },
      )) as ToolText;
      return {
        text: result.content.map(({ text }) => text).join('\n'),
        error: result.isError === true,
      };
    },
  };
};

interface Attached {
  id: number;
  instance: { id: number };
}

// Attaches `service` to the project through the route, as the owner's dialog does.
const attach = async (
  user: number,
  project: number,
  service: 'postgres' | 'dragonfly',
  databases?: Array<string>,
): Promise<Attached> => {
  const made = await h.api(user, 'POST', `/api/v1/projects/${project}/service-attachments`, {
    service,
    ...(databases === undefined ? {} : { databases }),
  });
  expect(made.status).toBe(201);
  return made.json as Attached;
};

const instances = async (): Promise<import('../modules/services/instances').Instances> =>
  (await import('../modules/services/services')).serviceInstances();

// The calls to the daemon that change something, the container named `<c>`.
const changes = (): Array<string> =>
  fake.calls
    .filter((call) => !call.startsWith('GET'))
    .map((call) => call.replaceAll(/hub-svc-[a-z]+-[0-9a-f-]+/g, '<c>'));

// Every password the hub holds in this process: each container's admin password, each sealed one.
const passwordsHeld = async (): Promise<Array<string>> => {
  const { default: Attachment } = await import('../database/models/ServiceAttachment');
  const { openServiceSecrets } = await import('../modules/secrets/serviceSecrets');
  const admin = [...fake.containers.values()].flatMap(({ env }) =>
    env
      .filter((entry) => /PASSWORD|requirepass/.test(entry))
      .map((entry) => entry.split('=')[1] ?? ''),
  );
  const sealed = await Promise.all(
    (await Attachment.findAll()).map(async (row) =>
      (await openServiceSecrets(row.userId, [row.secretId])).get(row.secretId),
    ),
  );
  return [...admin, ...sealed.flatMap((one) => (one === undefined ? [] : [one]))].filter(
    (one) => one.length >= 8,
  );
};

// Fails the start of an instance that is stopped: the container never gets healthy, and its log
// lines echo the admin password the way a service printing its settings would.
const failStart = (): void => {
  fake.behaviour.health = 'unhealthy';
  fake.behaviour.logs = ['FATAL: bad config', 'started with password ${env:POSTGRES_PASSWORD}'];
};

beforeAll(async () => {
  fake = await startFakeDaemon();
  restoreEnv = setEnv({ SERVICES_SOCKET: fake.socket });
  h = await startHarness();
  servers = createFakeServers();
  const { useServiceCatalog } = await import('../modules/services/services');
  useServiceCatalog(servers.registry, { pollMs: 1 });
  owner = await h.newUser();
  stranger = await h.newUser();
  accounts.set(owner, await h.newAccount(owner));
  accounts.set(stranger, await h.newAccount(stranger));
  const tools = [...TOOLS];
  agent = await h.newAgent(owner, { name: 'Builder', tools });
  strangerAgent = await h.newAgent(stranger, { name: 'Other builder', tools });
  for (const service of ['postgres', 'dragonfly']) {
    await h.api(owner, 'PATCH', `/api/v1/services/${service}`, { enabled: true });
  }
});

beforeEach(() => {
  fake.behaviour.health = 'healthy';
  fake.behaviour.logs = [];
  fake.behaviour.delay = null;
  fake.behaviour.fail = null;
});

afterAll(async () => {
  (await instances()).close();
  await h.stop();
  await fake.stop();
  restoreEnv();
});

// keeps the console quiet where a hook's refusal is logged on purpose
spyOn(console, 'error').mockImplementation(() => undefined);

describe('what a session reads and starts', () => {
  // High tier (whose project). Bug caught: services_status or services_start taking a project from
  // anything but the calling session's own row and user: one session reading (or starting) another
  // project's databases and variable names, another user's included, or a project's name or databases showing in an answer
  // meant for another.
  test("status shows only the calling session's project, never another project's or user's", async () => {
    const shop = await h.newProject(owner, 'Shop');
    const blog = await h.newProject(owner, 'Blog');
    const theirs = await h.newProject(stranger, 'Their store');
    const shopDb = await attach(owner, shop, 'postgres', ['shop_db']);
    const shopCache = await attach(owner, shop, 'dragonfly');
    const blogDb = await attach(owner, blog, 'postgres', ['blog_db']);
    const theirDb = await attach(stranger, theirs, 'postgres', ['secret_db']);
    const inShop = await caller(owner, agent, shop);
    const inBlog = await caller(owner, agent, blog);
    const theirOwn = await caller(stranger, strangerAgent, theirs);
    const rows: Array<[string, Caller, Array<string>, Array<string>]> = [
      [
        'the shop',
        inShop,
        ['Services of project Shop', 'shop_db', 'Dragonfly'],
        ['blog_db', 'secret_db', 'Blog', `hub_p${blog}`, `hub_p${theirs}`],
      ],
      [
        'the blog',
        inBlog,
        ['Services of project Blog', 'blog_db'],
        ['shop_db', 'secret_db', 'Dragonfly', 'Shop'],
      ],
      [
        'the stranger',
        theirOwn,
        ['Services of project Their store', 'secret_db'],
        ['shop_db', 'blog_db', 'Shop', 'Blog'],
      ],
    ];
    const seen = await Promise.all(
      rows.map(async ([, one]) => one.call('mcp__hub__services_status')),
    );
    for (const [index, [name, , wanted, unwanted]] of rows.entries()) {
      const text = seen[index]?.text ?? '';
      for (const part of wanted)
        expect([name, part, text.includes(part)]).toEqual([name, part, true]);
      for (const part of unwanted)
        expect([name, part, text.includes(part)]).toEqual([name, part, false]);
    }
    // a start acts on the calling project only: the blog's session starts the blog's database and
    // leaves the shop's and the stranger's stopped
    const door = await instances();
    const all = [shopDb, shopCache, blogDb, theirDb];
    await Promise.all(all.map(async ({ instance }) => door.stop(instance.id).done));
    await inBlog.call('mcp__hub__services_start');
    const states = await Promise.all(
      all.map(async ({ instance }) => (await door.find(instance.id)).state),
    );
    expect(states).toEqual(['stopped', 'stopped', 'running', 'stopped']);
  });

  // Medium tier (the two states a caller handles differently). Bug caught: a session with no
  // project, or a project with no attachment, answered with an error or an empty list instead of
  // what to do; a running step that holds an instance not told so, or one that does not hold it not
  // told it has no variables for it.
  test('a session with no project, a project with none attached, and what the step holds', async () => {
    const lone = await caller(owner, agent, null);
    expect((await lone.call('mcp__hub__services_status')).text).toContain(
      "attaches them in the project's Credentials tab",
    );
    const empty = await h.newProject(owner, 'Bare');
    const bare = await caller(owner, agent, empty);
    const bareStatus = await bare.call('mcp__hub__services_status');
    expect([bareStatus.error, bareStatus.text]).toEqual([
      false,
      "Project Bare has no service attached. The owner attaches a database or cache in the project's Credentials tab; a step that begins after that is given its variables.",
    ]);
    const project = await h.newProject(owner, 'Held');
    const made = await attach(owner, project, 'postgres', ['held_db']);
    const session = await caller(owner, agent, project);
    const before = await session.call('mcp__hub__services_status');
    expect(before.text).toContain('Your running step was given no variables for it');
    const { holderOf } = await import('../modules/services/attachments');
    const lease = (await instances()).acquireLease(
      made.instance.id,
      holderOf(project, `session:${session.sessionId}`),
    );
    const after = await session.call('mcp__hub__services_status');
    lease.release();
    expect(after.text).toContain('1 session of this project holds it, yours included');
    expect(after.text).toContain('DATABASE_URL (url held_db)');
  });

  // High tier. Bug caught: the optional service field starting an attachment the project does not
  // have, one another project (or user) attaches, or every attachment when it names one; a refusal
  // that lists another project's services.
  test('the service field refuses a service the project does not attach, and narrows a start', async () => {
    const here = await h.newProject(owner, 'Narrow');
    const there = await h.newProject(owner, 'Elsewhere');
    await attach(owner, here, 'postgres', ['narrow_db']);
    const elsewhere = await attach(owner, there, 'dragonfly');
    const session = await caller(owner, agent, here);
    await (await instances()).stop(elsewhere.instance.id).done;
    const before = fake.calls.length;
    const refused = await Promise.all(
      ['dragonfly', 'redis', 'Postgres', ''].map(async (service) =>
        session.call('mcp__hub__services_start', { service }),
      ),
    );
    expect(refused.map(({ error }) => error)).toEqual([true, true, true, true]);
    expect(refused[0]?.text).toBe(
      'Services not started: This project does not attach dragonfly. It attaches postgres.',
    );
    // another project's stopped instance was not started by any of them
    expect(fake.calls.slice(before).filter((call) => call.startsWith('POST'))).toEqual([]);
    expect((await (await instances()).find(elsewhere.instance.id)).state).toBe('stopped');
    const named = await session.call('mcp__hub__services_start', { service: 'postgres' });
    expect([named.error, named.text]).toEqual([false, expect.stringContaining('Postgres 18')]);
  });
});

describe('what an answer may hold', () => {
  // High tier (secrets). Bug caught: a password, or a connection URL that carries one, in any answer
  // of either tool: the admin password a container's log lines echo (a failed start), the project
  // user's password a failure text holds (an attachment's stored failure, whatever wrote it), the
  // variables listed with their values. Every state is read: running, stopped, a failed start, a
  // failed attachment, a start that fails again.
  test('no answer in any state holds a password or a URL that carries one', async () => {
    const project = await h.newProject(owner, 'Secretive');
    const made = await attach(owner, project, 'postgres', ['vault']);
    const session = await caller(owner, agent, project);
    const { default: Attachment } = await import('../database/models/ServiceAttachment');
    const { openServiceSecrets } = await import('../modules/secrets/serviceSecrets');
    const row = await Attachment.findByPk(made.id);
    const sealed =
      (await openServiceSecrets(owner, [row?.secretId ?? 0])).get(row?.secretId ?? 0) ?? '';
    expect(sealed.length).toBeGreaterThanOrEqual(8);
    const answers: Array<[string, string]> = [];
    const read = async (
      state: string,
      tool: Tool,
      input?: Record<string, unknown>,
    ): Promise<void> => {
      answers.push([state, (await session.call(tool, input)).text]);
    };
    await read('running', 'mcp__hub__services_status');
    await read('running, started', 'mcp__hub__services_start');
    // a failure text that holds the project user's password, as a later change might store it
    await Attachment.update(
      {
        failure: `the server said ${sealed} was refused (postgres://hub_p${project}:${sealed}@host/vault)`,
        failureKind: 'provision',
      },
      { where: { id: made.id } },
    );
    await read('attachment failed', 'mcp__hub__services_status');
    await Attachment.update({ failure: null, failureKind: null }, { where: { id: made.id } });
    await (await instances()).stop(made.instance.id).done;
    await read('stopped', 'mcp__hub__services_status');
    failStart();
    await read('start failed', 'mcp__hub__services_start');
    await read('failed', 'mcp__hub__services_status');
    await read('failed again', 'mcp__hub__services_start');
    const held = await passwordsHeld();
    expect(held).toContain(sealed);
    for (const [state, text] of answers) {
      for (const password of held) expect([state, text.includes(password)]).toEqual([state, false]);
      expect([state, /[a-z]+:\/\/[^\s:@]*:[^\s@]+@/.test(text)]).toEqual([state, false]);
    }
    // the lines it does give are the container's, with the password taken out
    expect(answers.find(([state]) => state === 'start failed')?.[1]).toContain(
      'started with password [secret: Postgres admin password]',
    );
  });
});

describe('starting', () => {
  // High tier (the one door). Bug caught: a start that is not idempotent (a second call starting or
  // recreating a container that is up), that starts a stopped instance by a path of its own (the
  // sequence of calls to the daemon is the one door's: a start of the container, nothing made new),
  // or that reports a stopped instance running.
  test('is idempotent, and starts a stopped instance through the one door', async () => {
    const project = await h.newProject(owner, 'Idle');
    const made = await attach(owner, project, 'postgres', ['idle_db']);
    const session = await caller(owner, agent, project);
    const mark = fake.calls.length;
    const twice = [
      await session.call('mcp__hub__services_start'),
      await session.call('mcp__hub__services_start'),
    ];
    expect(twice.map(({ text, error }) => [error, text])).toEqual([
      [false, 'Postgres 18: running.'],
      [false, 'Postgres 18: running.'],
    ]);
    expect(fake.calls.slice(mark).every((call) => call.startsWith('GET'))).toBe(true);
    await (await instances()).stop(made.instance.id).done;
    const stopped = await session.call('mcp__hub__services_status');
    expect(stopped.text).toContain('State: stopped.');
    fake.calls.length = 0;
    const started = await session.call('mcp__hub__services_start');
    const again = await session.call('mcp__hub__services_start');
    expect([started.text, again.text]).toEqual(['Postgres 18: running.', 'Postgres 18: running.']);
    expect(changes()).toEqual(['POST /containers/<c>/start']);
    expect((await (await instances()).find(made.instance.id)).state).toBe('running');
  });

  // High tier. Bug caught: a failed start answered as a success, or without the container's last
  // log lines; the instance left running for its restart policy to loop, or left starting; the lines
  // carrying the admin password; a failed instance that a second call does not start again, so it
  // stays failed until the owner clicks Start.
  test('a failed start answers the scrubbed lines and leaves it failed, and the next call starts it again', async () => {
    const project = await h.newProject(owner, 'Broken');
    const made = await attach(owner, project, 'postgres', ['broken_db']);
    const session = await caller(owner, agent, project);
    await (await instances()).stop(made.instance.id).done;
    failStart();
    const failed = await session.call('mcp__hub__services_start');
    expect(failed.error).toBe(true);
    expect(failed.text).toContain('Postgres 18: did not start.');
    expect(failed.text).toContain('FATAL: bad config');
    expect(failed.text).toContain('started with password [secret: Postgres admin password]');
    expect((await (await instances()).find(made.instance.id)).state).toBe('failed');
    const { default: Instance } = await import('../database/models/ServiceInstance');
    const { containerName } = await import('../modules/services/containers');
    const row = await Instance.findByPk(made.instance.id);
    expect(fake.containers.get(row === null ? '' : containerName(row))?.status).toBe('exited');
    const shown = await session.call('mcp__hub__services_status');
    expect(shown.text).toContain('State: failed.');
    expect(shown.text).toContain('To start it: services_start with service "postgres".');
    // the cause is cured; the next call starts it again, by the one door's own calls
    fake.behaviour.health = 'healthy';
    fake.calls.length = 0;
    const retried = await session.call('mcp__hub__services_start');
    expect([retried.error, retried.text]).toEqual([false, 'Postgres 18: running.']);
    expect(changes()).toEqual(['POST /containers/<c>/start']);
    expect((await session.call('mcp__hub__services_status')).text).not.toContain(
      'Last start failed',
    );
  });

  // High tier (liveness). Bug caught: a call that outlasts the CLI's own timeout, or a Stop that
  // leaves the call waiting on a slow start, and a wait that cuts the start itself short: a start
  // slower than the wait must answer "still starting" and finish on its own; a Stop must end the
  // call at once and leave the start going.
  test('answers before the hub limit with a start still going, and a Stop ends the call at once', async () => {
    const project = await h.newProject(owner, 'Slow');
    const made = await attach(owner, project, 'postgres', ['slow_db']);
    const quick: HubToolLimits = { toolTimeoutMs: 3_040, waitMs: 40 };
    const session = await caller(owner, agent, project, quick);
    const door = await instances();
    await door.stop(made.instance.id).done;
    fake.behaviour.delay = { path: /\/start$/, ms: 200 };
    const cutOff = await session.call('mcp__hub__services_start');
    expect(cutOff.error).toBe(false);
    expect(cutOff.text).toContain('still starting');
    expect(cutOff.text).toContain(
      "The hub's wait for one tool call ended with a start still going on.",
    );
    await door.ensureRunning(made.instance.id);
    expect((await session.call('mcp__hub__services_status')).text).toContain('State: running');
    // the same slow start, stopped by the owner's Stop after 20 ms
    await door.stop(made.instance.id).done;
    const patient = await caller(owner, agent, project);
    const stop = new AbortController();
    setTimeout(() => {
      stop.abort(new Error('Stopped'));
    }, 20);
    const began = performance.now();
    const stopped = await patient.call('mcp__hub__services_start', {}, stop.signal);
    expect(performance.now() - began).toBeLessThan(150);
    expect([stopped.error, stopped.text]).toEqual([
      true,
      'Services not started: This call was stopped before the services answered. A start already under way goes on; services_status shows where it is.',
    ]);
    // the start it began finishes for anyone waiting on it
    expect((await door.ensureRunning(made.instance.id)).state).toBe('running');
  });
});
