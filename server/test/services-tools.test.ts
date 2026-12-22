import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { HubToolName } from '../../shared/validation/Claude';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { COOLDOWN_MS } from '../modules/services/projectTools';
import { setEnv } from './envVars';
import { createFakeServers } from './fakeServiceServers';
import type { FakeServers } from './fakeServiceServers';
import { fakeClock } from './fakeClock';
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
 * and the `service` field), and what an answer may hold (no password, address, port, host or
 * another project's name, in any state). The start's contract is High tier too, as the one door
 * every start goes through: idempotent, a stopped or a failed instance started again, a failed
 * start's scrubbed lines, a retry of a broken attachment gated on its own instance, a cooldown
 * after a failure, and a call that cannot wait. Fifteen tests for the two tools: past the usual
 * eight for a High-tier unit, since each is a separate contract with its own setup and its own
 * shipped-bug risk (the refusals, the retry, the share, the order, the cooldown, the scrub of a
 * failed start's lines, the stored cause), and the cases of one contract are rows of one table.
 * The answers' wording by state is in services-tools-answers.test.ts.
 */

const TOOLS = [
  'mcp__hub__services_status',
  'mcp__hub__services_start',
] as const satisfies ReadonlyArray<HubToolName>;

type Tool = (typeof TOOLS)[number];

let h: Harness;
let fake: FakeDaemon;
// the time the tools' cooldown after a failed start reads; moved by the test
const toolClock = fakeClock();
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
  const ops = opsMadeElsewhere(
    { userId: user, sessionId, agentId },
    limits,
    () => undefined,
    () => undefined,
  );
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
  instance: { id: number; port: number };
}

// Attaches `service` to the project through the route, as the owner's dialog does.
const attach = async (
  user: number,
  project: number,
  service: 'postgres' | 'dragonfly' | 'mysql',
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

// Holds the daemon's answer to the start of the instance whose container name matches, until
// `release`; `reached` resolves once the request is in. Ordering by the daemon's own state, never
// by a clock.
const holdStart = (
  container: RegExp,
): { reached: Promise<void>; release: () => void; open: () => boolean } => {
  const gate = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  let opened = false;
  fake.behaviour.hold = {
    path: new RegExp(`${container.source}.*/start$`),
    until: gate.promise,
    reached: reached.resolve,
  };
  return {
    reached: reached.promise,
    release: () => {
      opened = true;
      gate.resolve();
    },
    open: () => opened,
  };
};

beforeAll(async () => {
  fake = await startFakeDaemon();
  restoreEnv = setEnv({ SERVICES_SOCKET: fake.socket });
  h = await startHarness();
  servers = createFakeServers();
  // loaded here so the first test does not pay for them against its second of limit
  await Promise.all([
    import('../database/models/Session'),
    import('../modules/claude/tools'),
    import('../modules/sessions/hubOpsElsewhere'),
  ]);
  const { useServiceCatalog } = await import('../modules/services/services');
  useServiceCatalog(servers.registry, { pollMs: 1, toolClock });
  owner = await h.newUser();
  stranger = await h.newUser();
  accounts.set(owner, await h.newAccount(owner));
  accounts.set(stranger, await h.newAccount(stranger));
  const tools = [...TOOLS];
  agent = await h.newAgent(owner, { name: 'Builder', tools });
  strangerAgent = await h.newAgent(stranger, { name: 'Other builder', tools });
  for (const service of ['postgres', 'dragonfly', 'mysql']) {
    await h.api(owner, 'PATCH', `/api/v1/services/${service}`, { enabled: true });
  }
});

beforeEach(() => {
  fake.behaviour.health = 'healthy';
  fake.behaviour.logs = [];
  fake.behaviour.delay = null;
  fake.behaviour.hold = null;
  fake.behaviour.fail = null;
  servers.failNext.message = null;
  servers.failFor.clear();
  servers.adminRefused.on = false;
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
    const [shopDb, shopCache, blogDb, theirDb] = await Promise.all([
      attach(owner, shop, 'postgres', ['shop_db']),
      attach(owner, shop, 'dragonfly'),
      attach(owner, blog, 'postgres', ['blog_db']),
      attach(stranger, theirs, 'postgres', ['secret_db']),
    ]);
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
    expect(before.text).toContain(
      'If the service was attached after your step began, your step has no variables for it',
    );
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
    // the cooldown after the first failure has run out, so this one tries and fails again
    toolClock.advance(COOLDOWN_MS);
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
    // the cause is cured and the cooldown has run out; the next call starts it again, by the one
    // door's own calls
    fake.behaviour.health = 'healthy';
    toolClock.advance(COOLDOWN_MS);
    fake.calls.length = 0;
    const retried = await session.call('mcp__hub__services_start');
    expect([retried.error, retried.text]).toEqual([false, 'Postgres 18: running.']);
    expect(changes()).toEqual(['POST /containers/<c>/start']);
    expect((await session.call('mcp__hub__services_status')).text).not.toContain(
      'Last start failed',
    );
  });

  // High tier (liveness). Bug caught: a call that outlasts the CLI's own timeout, and a wait that
  // cuts the start itself short: a start slower than the wait must answer "still starting" (not an
  // error) and finish on its own.
  test('answers before the hub limit with a start still going', async () => {
    const project = await h.newProject(owner, 'Slow');
    const made = await attach(owner, project, 'postgres', ['slow_db']);
    const quick: HubToolLimits = { toolTimeoutMs: 3_040, waitMs: 40 };
    const session = await caller(owner, agent, project, quick);
    const door = await instances();
    await door.stop(made.instance.id).done;
    const held = holdStart(/postgres/);
    try {
      const cutOff = await session.call('mcp__hub__services_start');
      expect(held.open()).toBe(false);
      expect(cutOff.error).toBe(false);
      expect(cutOff.text).toContain('still starting');
      expect(cutOff.text).toContain(
        "The hub's wait for one tool call ended with a start still going on.",
      );
    } finally {
      held.release();
    }
    expect((await door.ensureRunning(made.instance.id)).state).toBe('running');
    expect((await session.call('mcp__hub__services_status')).text).toContain('State: running');
  });

  // High tier (liveness). Bug caught: a Stop that leaves the call waiting on a slow start, or that
  // cuts the start short for everyone else; a Stop that has already fired and still starts instances.
  // The call must return while the daemon still holds the start (only the Stop can have ended it,
  // whatever the machine's speed), and the start it began finishes for anyone waiting on it.
  test('a Stop ends the call at once and leaves the start going; one already fired starts nothing', async () => {
    const project = await h.newProject(owner, 'Stoppable');
    const made = await attach(owner, project, 'postgres', ['stoppable_db']);
    const door = await instances();
    await door.stop(made.instance.id).done;
    const patient = await caller(owner, agent, project);
    // A Stop that fired before the call: no start may begin. A start that did would be queued on
    // the instance's lock and reach the daemon, where it is held; a stop of the instance, queued
    // behind it, would wait for it, so the daemon's record and the stop race, and the stop must win.
    const fired = new AbortController();
    fired.abort(new Error('Stopped'));
    const early = holdStart(/postgres/);
    try {
      const before = await patient.call('mcp__hub__services_start', {}, fired.signal);
      expect(before.error).toBe(true);
      await Bun.sleep(0);
      const first = await Promise.race([
        door.stop(made.instance.id).done.then(() => 'nothing began'),
        early.reached.then(() => 'a start began'),
      ]);
      expect(first).toBe('nothing began');
    } finally {
      early.release();
    }
    const held = holdStart(/postgres/);
    const stop = new AbortController();
    try {
      const pending = patient.call('mcp__hub__services_start', {}, stop.signal);
      await held.reached;
      stop.abort(new Error('Stopped'));
      const stopped = await pending;
      expect(held.open()).toBe(false);
      expect([stopped.error, stopped.text]).toEqual([
        true,
        'Services not started: This call was stopped before the services answered. A start already under way goes on; services_status shows where it is.',
      ]);
    } finally {
      held.release();
    }
    // the start it began finishes for anyone waiting on it
    expect((await door.ensureRunning(made.instance.id)).state).toBe('running');
  });
});

// Waits on the state itself (a row, a call) for up to about half a second, and says whether it held.
const until = async (check: () => Promise<boolean>): Promise<boolean> => {
  for (let tries = 0; tries < 250; tries += 1) {
    if (await check()) return true;
    await Bun.sleep(2);
  }
  return false;
};

const attachmentRow = async (
  id: number,
): Promise<import('../database/models/ServiceAttachment').default> => {
  const { default: Attachment } = await import('../database/models/ServiceAttachment');
  const row = await Attachment.findByPk(id);
  if (row === null) throw new Error(`no attachment ${id}`);
  return row;
};

// Writes a failure on the attachment as a start's provisioning would have left it.
const breakAttachment = async (id: number, failure: string): Promise<void> => {
  const { default: Attachment } = await import('../database/models/ServiceAttachment');
  await Attachment.update({ failure, failureKind: 'provision' }, { where: { id } });
};

describe('a broken attachment', () => {
  // High tier (an agent changed the instance's admin password). Bug caught: the hub's admin sign-in
  // refused, recorded as a provision failure whose cure text says services_start tries again, which
  // cannot cure it: only the owner's wipe does. The answer must say the wipe once and not offer a retry.
  test('a refused admin sign-in is answered with the owner wiping the instance, not a retry', async () => {
    const project = await h.newProject(owner, 'Changed admin password');
    const made = await attach(owner, project, 'postgres', ['changed_db']);
    const session = await caller(owner, agent, project);
    await breakAttachment(made.id, 'the server refused the statement.');
    servers.adminRefused.on = true;
    const answer = await session.call('mcp__hub__services_start');
    expect(answer.error).toBe(true);
    expect(answer.text).toContain('its admin password no longer matches the one the hub holds');
    expect(answer.text).toContain('only the owner can cure it, by wiping the instance');
    expect(answer.text).not.toContain('services_start tries again');
    const status = await session.call('mcp__hub__services_status');
    expect(status.text).toContain('only the owner can cure it, by wiping the instance');
    expect(status.text).not.toContain('services_start tries again');
  });

  // High tier (the one door's retry). Bug caught: the retry of a broken attachment run only after
  // every instance has started (so Postgres's retry waits for Dragonfly's image pull, and on a
  // cut-off is dropped, the answer then reading "running."): each retry must be gated on its own
  // instance's start. The slow start is held at the daemon, and the retry must finish while it is.
  test("is tried again on its own instance's start, not after another instance's slow one", async () => {
    const project = await h.newProject(owner, 'Retry');
    const db = await attach(owner, project, 'postgres', ['retry_db']);
    const cache = await attach(owner, project, 'dragonfly');
    const session = await caller(owner, agent, project);
    await (await instances()).stop(cache.instance.id).done;
    await breakAttachment(db.id, 'the server refused the statement.');
    const held = holdStart(/dragonfly/);
    try {
      const pending = session.call('mcp__hub__services_start');
      await held.reached;
      const cleared = await until(async () => (await attachmentRow(db.id)).failure === null);
      expect([cleared, held.open()]).toEqual([true, false]);
      held.release();
      const answer = await pending;
      expect(answer.text).toContain('Postgres 18: running.');
      expect([answer.error, answer.text.includes('could not be made')]).toEqual([false, false]);
    } finally {
      held.release();
    }
  });

  // High tier. Bug caught: a retry that fails again answered as "running." with the cause stated
  // twice (once as the refusal, once as the attachment's note) and the cure worded twice, or not an
  // error. The cause and the cure appear once, the headline says the attachment is not usable, and
  // the attachment is made once the cause is cured (after the cooldown).
  test('a retry that fails again is an error that says the cause and the cure once', async () => {
    const project = await h.newProject(owner, 'Stubborn');
    const made = await attach(owner, project, 'postgres', ['stubborn_db']);
    const session = await caller(owner, agent, project);
    await breakAttachment(made.id, 'the server refused the statement.');
    servers.failFor.add(`hub_p${project}`);
    const again = await session.call('mcp__hub__services_start');
    expect(again.error).toBe(true);
    expect(again.text).toContain('Postgres 18: running, but its attachment is not usable.');
    const said = (text: string, part: string): number => text.split(part).length - 1;
    expect([
      said(again.text, 'the server refused the statement.'),
      said(again.text, 'could not be made'),
      said(again.text, 'services_start tries again'),
      said(again.text, "removing an attachment removes the project's whole Postgres instance"),
    ]).toEqual([1, 1, 1, 1]);
    // cured, and the cooldown run out: the next call makes it
    servers.failFor.clear();
    toolClock.advance(COOLDOWN_MS);
    const cured = await session.call('mcp__hub__services_start');
    expect([cured.error, cured.text, (await attachmentRow(made.id)).failure]).toEqual([
      false,
      'Postgres 18: running.',
      null,
    ]);
  });
});

describe('a start that cannot be made', () => {
  // High tier (what the agent is told). Bug caught: a refusal (a service switched off, a version
  // no longer allowed) or a daemon that answered nothing sensible headlined "running." or "stopped."
  // with no error, the daemon's own line (its route, its container) shown to the agent, a refusal
  // held back by the cooldown when the owner has cured it, and a daemon failure NOT cooled, so a
  // looping agent keeps the instance's lock busy.
  test.each([
    {
      name: 'a service the owner switched off',
      headline: 'Postgres 18: could not be started.',
      problem: 'Postgres is switched off in Settings › Services',
      cooled: false,
    },
    {
      name: 'a version no longer allowed',
      headline: 'Postgres 18: could not be started.',
      problem: 'Postgres 18 is not an allowed version; allow it in Settings › Services',
      cooled: false,
    },
    {
      name: 'a daemon that refuses the check',
      headline: 'Postgres 18: could not be checked.',
      problem: 'The services daemon did not answer, or refused the call. Try again later.',
      cooled: true,
    },
    {
      name: 'an answer from the daemon the hub cannot read',
      headline: 'Postgres 18: could not be checked.',
      problem: 'The hub could not start it. Try again later.',
      cooled: true,
    },
  ] as const)('$name', async ({ name, headline, problem, cooled }) => {
    const project = await h.newProject(owner, `Refused ${name}`);
    const made = await attach(owner, project, 'postgres', ['refused_db']);
    const session = await caller(owner, agent, project);
    const door = await instances();
    const { default: Setting } = await import('../database/models/ServiceSetting');
    const inspect = /\/containers\/[^/]+\/json$/;
    if (name === 'a service the owner switched off') {
      await door.stop(made.instance.id).done;
      await Setting.update({ enabled: false }, { where: { service: 'postgres' } });
    } else if (name === 'a version no longer allowed') {
      await door.stop(made.instance.id).done;
      await Setting.update({ allowedVersions: ['17'] }, { where: { service: 'postgres' } });
    } else if (name === 'a daemon that refuses the check') {
      fake.behaviour.fail = { path: inspect, status: 500, message: 'boom in /var/lib/docker' };
    } else {
      fake.behaviour.fail = { path: inspect, status: 200, message: 'not a container' };
    }
    try {
      const first = await session.call('mcp__hub__services_start');
      const second = await session.call('mcp__hub__services_start');
      expect([first.error, first.text.split('\n')[0], first.text.includes(problem)]).toEqual([
        true,
        headline,
        true,
      ]);
      for (const hidden of ['boom', '/var/lib', 'not a container', 'GET /containers']) {
        expect([hidden, first.text.includes(hidden)]).toEqual([hidden, false]);
      }
      // a refusal is told again as it is; a failure to reach the daemon waits out the cooldown
      expect(second.text.includes('short cooldown')).toBe(cooled);
    } finally {
      fake.behaviour.fail = null;
      await Setting.update(
        { enabled: true, allowedVersions: null },
        { where: { service: 'postgres' } },
      );
    }
    const cured = await session.call('mcp__hub__services_start');
    expect([cured.error, cured.text.split('\n')[0]]).toEqual(
      cooled ? [true, headline] : [false, 'Postgres 18: running.'],
    );
  });

  // High tier (a looping agent holding a failing instance's lock). Bug caught: a tool that starts a
  // crash-looping instance again on every call; a cooldown that holds the owner's Start button or
  // a launch back, that never ends, or that still blames an instance the owner has since started.
  test('a failed start is not tried again for a short cooldown, and the owner’s Start is not held', async () => {
    const project = await h.newProject(owner, 'Looping');
    const made = await attach(owner, project, 'postgres', ['looping_db']);
    const session = await caller(owner, agent, project);
    const door = await instances();
    await door.stop(made.instance.id).done;
    failStart();
    const startsOf = (): number =>
      fake.calls.filter((call) => call.startsWith('POST') && call.endsWith('/start')).length;
    const first = await session.call('mcp__hub__services_start');
    expect([first.error, first.text]).toEqual([true, expect.stringContaining('did not start')]);
    const tried = startsOf();
    // five seconds on: the last failure again, with what remains, and nothing sent to the daemon
    toolClock.advance(5_000);
    const cooling = await session.call('mcp__hub__services_start');
    expect(cooling.error).toBe(true);
    expect(cooling.text).toContain('Postgres 18: did not start.');
    expect(cooling.text).toContain('FATAL: bad config');
    expect(cooling.text).toContain('a short cooldown: 10 more seconds');
    expect(startsOf()).toBe(tried);
    // the cooldown is over: it tries again, and fails again
    toolClock.advance(10_000);
    const again = await session.call('mcp__hub__services_start');
    expect([again.error, startsOf()]).toEqual([true, tried + 1]);
    expect(again.text).not.toContain('short cooldown');
    // the owner's Start button is not held by it; once the instance runs, the tool says so
    fake.behaviour.health = 'healthy';
    const clicked = await h.api(
      owner,
      'POST',
      `/api/v1/service-instances/${made.instance.id}/start`,
    );
    expect(clicked.status).toBe(202);
    expect((await door.ensureRunning(made.instance.id)).state).toBe('running');
    const running = await session.call('mcp__hub__services_start');
    expect([running.error, running.text]).toEqual([false, 'Postgres 18: running.']);
  });
});

describe('several instances in one call', () => {
  // High tier (one door, shared). Bug caught: two sessions of one project, each starting the stopped
  // instance on its own (two creates, two start hooks racing to provision the same user). The
  // daemon sees one start; both callers get the outcome.
  test('two sessions of one project calling at once share one start', async () => {
    const project = await h.newProject(owner, 'Crowd');
    const made = await attach(owner, project, 'postgres', ['crowd_db']);
    const [one, two] = [await caller(owner, agent, project), await caller(owner, agent, project)];
    await (await instances()).stop(made.instance.id).done;
    fake.calls.length = 0;
    const held = holdStart(/postgres/);
    try {
      const first = one.call('mcp__hub__services_start');
      const second = two.call('mcp__hub__services_start');
      await held.reached;
      held.release();
      const answers = await Promise.all([first, second]);
      expect(answers.map(({ error, text }) => [error, text])).toEqual([
        [false, 'Postgres 18: running.'],
        [false, 'Postgres 18: running.'],
      ]);
      expect(changes()).toEqual(['POST /containers/<c>/start']);
    } finally {
      held.release();
    }
  });

  // High tier. Bug caught: a mixed outcome (one instance running, one failed) answered as all
  // started or all failed, or listed in the order the starts happened to finish: the answer is an
  // error, says each instance's own outcome, and lists them in the attachments' order. Dragonfly's
  // start fails while Postgres's is still held at the daemon, so it finishes first.
  test('one running and one failed answer each, in the attachments’ order', async () => {
    const project = await h.newProject(owner, 'Mixed');
    const db = await attach(owner, project, 'postgres', ['mixed_db']);
    const cache = await attach(owner, project, 'dragonfly');
    const session = await caller(owner, agent, project);
    const door = await instances();
    await Promise.all([db, cache].map(async ({ instance }) => door.stop(instance.id).done));
    fake.behaviour.fail = { path: /dragonfly.*\/start$/, status: 500, message: 'no space left' };
    const held = holdStart(/postgres/);
    try {
      const pending = session.call('mcp__hub__services_start');
      await held.reached;
      const failedFirst = await until(
        async () => (await door.find(cache.instance.id)).state === 'failed',
      );
      expect([failedFirst, held.open()]).toEqual([true, false]);
      held.release();
      const answer = await pending;
      const lines = answer.text.split('\n\n');
      expect(answer.error).toBe(true);
      expect(lines[0]).toBe('Postgres 18: running.');
      expect(lines[1]).toContain('Dragonfly');
      expect(lines[1]).toContain('did not start');
      expect(lines[1]).toContain('no space left');
    } finally {
      held.release();
    }
  });
});

describe('what an answer may name', () => {
  // High tier (addresses and users in a failed start's lines). Bug caught: a failed instance's last
  // log lines handed to the agent with the server's address, the services host, the instance's
  // published port or a project's user name in them, or with its own database names taken out.
  test('a failed instance’s lines name no address, host, port or user', async () => {
    const alpha = await h.newProject(owner, 'Alpha');
    const mine = await attach(owner, alpha, 'mysql', ['alpha_data']);
    const { port } = mine.instance;
    const door = await instances();
    await door.stop(mine.instance.id).done;
    fake.behaviour.health = 'unhealthy';
    fake.behaviour.logs = [
      `Access denied for user 'hub_p${alpha}'@'172.18.0.5'`,
      `Unknown database alpha_data on services-host:${port}`,
      'alpha_data_t2 is ours',
    ];
    const inAlpha = await caller(owner, agent, alpha);
    const started = await inAlpha.call('mcp__hub__services_start');
    expect(started.error).toBe(true);
    expect(started.text).toContain('alpha_data_t2 is ours');
    expect(started.text).toContain("Access denied for user '[this project's user]'@'[address]'");
    expect(started.text).toContain('Unknown database alpha_data on [services host]:[port]');
    expect(
      [`hub_p${alpha}`, '172.18.0.5', 'services-host', `${port}`].filter((part) =>
        started.text.includes(part),
      ),
    ).toEqual([]);
  });

  // High tier (secrets and addresses). Bug caught: an attachment's stored failure holding the
  // driver's own text ("connect ECONNREFUSED <address>:<port>", the admin user), shown to the owner
  // and to the agent while the spec says an answer holds no address or user; and a free text a later
  // change stores raw (an address, the services host, a port, another project's user) leaving the
  // tool unscrubbed. A connection refused is stored as the plain cause; the tool scrubs the rest.
  test('a connection refused is stored in words, and no answer holds an address, host, port or user', async () => {
    const project = await h.newProject(owner, 'Refusing');
    const other = await h.newProject(owner, 'Next door');
    const made = await attach(owner, project, 'postgres', ['refusing_db']);
    const session = await caller(owner, agent, project);
    const door = await instances();
    await door.stop(made.instance.id).done;
    servers.failNext.message = `connect ECONNREFUSED 172.18.0.9:${made.instance.port} as admin hub_p${other}`;
    expect((await door.ensureRunning(made.instance.id)).state).toBe('running');
    const stored = (await attachmentRow(made.id)).failure;
    expect(stored).toBe('the hub lost its connection to the server.');
    const status = await session.call('mcp__hub__services_status');
    expect(status.text).toContain(`Its user or databases could not be made: ${stored}`);
    // a text stored raw by a later change
    await breakAttachment(
      made.id,
      `could not reach services-host:${made.instance.port} (172.18.0.9:5432) as hub_p${other} and hub_p${project}`,
    );
    const raw = await session.call('mcp__hub__services_status');
    expect(raw.text).toContain(
      "could not reach [services host]:[port] ([address]) as [another project] and [this project's user]",
    );
    for (const text of [status.text, raw.text]) {
      for (const part of ['ECONNREFUSED', '172.18.0.9', 'services-host', `${made.instance.port}`]) {
        expect([part, text.includes(part)]).toEqual([part, false]);
      }
    }
  });
});
