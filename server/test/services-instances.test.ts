import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { ServiceState } from '../../shared/validation/Services';
import { serviceStates } from '../../shared/validation/Services';
import { createDaemon } from '../modules/services/daemon';
import type { ServiceDefinition } from '../modules/services/definition';
import type { Clock, Instances } from '../modules/services/instances';
import type { InstanceEvent } from '../modules/services/state';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The services' instance lifecycle (modules/services/instances.ts, state.ts, keeper.ts,
 * registry.ts) against a real scratch database and a fake Engine API on a unix socket
 * (fakeDaemon.ts), so the daemon client's requests and its reading of the answers are the real
 * ones. High tier throughout: the state machine, the one door's concurrency, failure and timeout,
 * leases and the idle timer, and the image mapping all decide what runs and what is stopped.
 */

let db: ScratchDatabase;
let fake: FakeDaemon;
let modules: {
  instances: typeof import('../modules/services/instances');
  registry: typeof import('../modules/services/registry');
  settings: typeof import('../modules/services/settings');
  state: typeof import('../modules/services/state');
  startError: typeof import('../modules/services/startError');
  project: number;
};
const made: Array<Instances> = [];

// A clock whose timers run only when the test moves it forward.
const fakeClock = (): Clock & { advance: (ms: number) => void } => {
  let now = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 1;
  return {
    now: () => now,
    setTimeout: (run, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, run });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as unknown as number);
    },
    advance: (ms) => {
      now += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at <= now && timers.delete(id)) timer.run();
      }
    },
  };
};

const make = (
  options: {
    clock?: Clock;
    startTimeoutMs?: number;
    socket?: string;
    extra?: ServiceDefinition;
  } = {},
): Instances => {
  const { registry, createRegistry } = modules.registry;
  const instances = modules.instances.createInstances({
    daemon: createDaemon(options.socket ?? fake.socket),
    registry: createRegistry(
      options.extra === undefined ? registry.list() : [...registry.list(), options.extra],
    ),
    host: 'services-host',
    pollMs: 5,
    startTimeoutMs: options.startTimeoutMs ?? 500,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  made.push(instances);
  return instances;
};

const errorOf = async (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => null,
    (error: unknown) => error,
  );

// What `read` answers once `done` holds for it, waiting on the work a timer began (a lease ending,
// the idle stop), which runs on its own; the last answer when it never holds.
const eventually = async <T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> => {
  let value = await read();
  for (let i = 0; i < 100 && !done(value); i += 1) {
    await Bun.sleep(2);
    value = await read();
  }
  return value;
};

beforeAll(async () => {
  db = await startScratchDatabase();
  fake = await startFakeDaemon();
  const { default: User } = await import('../database/models/User');
  const { default: Project } = await import('../database/models/Project');
  const user = await User.create({ email: 'svc@test.local', password: 'unused', name: 'svc' });
  const project = await Project.create({
    userId: user.id,
    name: 'Shop',
    githubUrl: null,
    workspacePath: `/workspaces/${crypto.randomUUID()}`,
  });
  modules = {
    instances: await import('../modules/services/instances'),
    registry: await import('../modules/services/registry'),
    settings: await import('../modules/services/settings'),
    state: await import('../modules/services/state'),
    startError: await import('../modules/services/startError'),
    project: project.id,
  };
  for (const service of ['postgres', 'mysql', 'dragonfly']) {
    await modules.settings.updateServiceSettings(service, { enabled: true });
  }
  await modules.settings.updateServicesSettings({ idleMinutes: 30 });
});

beforeEach(async () => {
  const { default: ServiceInstance } = await import('../database/models/ServiceInstance');
  await ServiceInstance.destroy({ where: {} });
  fake.containers.clear();
  fake.volumes.clear();
  fake.calls.length = 0;
  Object.assign(fake.behaviour, { health: 'healthy', logs: [], pullError: null });
});

afterEach(() => {
  for (const instances of made.splice(0)) instances.close();
});

afterAll(async () => {
  await fake.stop();
  await db.stop();
});

describe('the state machine', () => {
  // High tier (state machine). Bug caught: a transition the lifecycle was not written for let
  // through (a stop that lands as running, a start over a running container, a failure written over
  // a healthy start) or a legitimate one refused.
  const allowed: Record<InstanceEvent, Partial<Record<ServiceState, ServiceState>>> = {
    start: { stopped: 'starting', failed: 'starting' },
    healthy: { starting: 'running' },
    startFailed: { starting: 'failed' },
    stop: { running: 'stopping', starting: 'stopping', failed: 'stopping' },
    stopped: { stopping: 'stopped' },
    adopt: {
      stopped: 'running',
      starting: 'running',
      running: 'running',
      stopping: 'running',
      failed: 'running',
    },
    lost: {
      stopped: 'stopped',
      starting: 'stopped',
      running: 'stopped',
      stopping: 'stopped',
      failed: 'failed',
    },
    unreachable: { starting: 'failed', running: 'failed', stopping: 'failed' },
  };
  const cases = Object.entries(allowed).flatMap(([event, to]) =>
    serviceStates.map((from) => [event, from, to[from] ?? null] as const),
  );
  test.each(cases)('%s from %s -> %p', (event, from, to) => {
    const { nextState, InvalidTransition } = modules.state;
    if (to === null) {
      expect(() => nextState(from, event as InstanceEvent)).toThrow(InvalidTransition);
    } else {
      expect(nextState(from, event as InstanceEvent)).toBe(to);
    }
  });
});

describe('versions and images', () => {
  // High tier (validator: what image the daemon pulls). Bug caught: an image from another registry,
  // repository or digest smuggled in through a version, an unlisted version started, or a version
  // mapped to the wrong tag.
  test.each([
    ['postgres', '18', ['18'], 'postgres:18'],
    ['mysql', '5.7', ['8.4', '5.7'], 'mysql:5.7'],
    ['dragonfly', '1.38.0', ['1.38.0'], 'docker.dragonflydb.io/dragonflydb/dragonfly:v1.38.0'],
    ['postgres', '17', ['18'], 'not allowed'],
    ['postgres', 'evil.io/postgres:18', ['evil.io/postgres:18'], 'not a version'],
    ['postgres', '18@sha256:00', ['18@sha256:00'], 'not a version'],
    ['postgres', '../18', ['../18'], 'not a version'],
    ['postgres', '', [''], 'not a version'],
    ['postgres', `1${'8'.repeat(64)}`, [`1${'8'.repeat(64)}`], 'not a version'],
  ])('%s %p allowed %p -> %p', (service, version, allowed, expected) => {
    const { imageOf, registry } = modules.registry;
    const definition = registry.get(service);
    let answer: string;
    try {
      answer = imageOf(definition, version, allowed);
    } catch (error) {
      answer = (error as Error).message.includes('not an allowed')
        ? 'not allowed'
        : 'not a version';
    }
    expect(answer).toBe(expected);
  });
});

describe('the one door', () => {
  // High tier (concurrency). Bug caught: two callers at once creating two containers or starting
  // one twice, or the second caller answered before the health check passed.
  test('two callers share one start and both get the running instance', async () => {
    const instances = make();
    const instance = await instances.findOrCreate({
      service: 'postgres',
      version: '18',
      projectId: modules.project,
    });
    const [a, b] = await Promise.all([
      instances.ensureRunning(instance.id),
      instances.ensureRunning(instance.id),
    ]);
    expect([a.state, b.state]).toEqual(['running', 'running']);
    expect(fake.calls.filter((call) => call === 'POST /containers/create')).toHaveLength(1);
    expect(fake.calls.filter((call) => call.endsWith('/start'))).toHaveLength(1);
    // and a third, later, finds it running and starts nothing
    await instances.ensureRunning(instance.id);
    expect(fake.calls.filter((call) => call.endsWith('/start'))).toHaveLength(1);
  });

  // High tier. Bug caught: a failed start that loses the container's log lines, leaves the row
  // starting, or leaves the container running for its restart policy to loop.
  test('a failed start throws and stores the log lines, and stops the container', async () => {
    const instances = make();
    fake.behaviour.health = 'unhealthy';
    fake.behaviour.logs = ['FATAL: bad config', 'shutting down'];
    const instance = await instances.findOrCreate({
      service: 'postgres',
      version: '18',
      projectId: modules.project,
    });
    const error = await errorOf(instances.ensureRunning(instance.id));
    expect(error).toBeInstanceOf(modules.startError.ServiceStartError);
    expect((error as { logLines: Array<string> }).logLines).toEqual([
      'FATAL: bad config',
      'shutting down',
    ]);
    const after = await instances.find(instance.id);
    expect(after.state).toBe('failed');
    expect(after.failure).toBe('Its health check failed\nFATAL: bad config\nshutting down');
    expect([...fake.containers.values()][0]?.status).toBe('exited');
  });

  // High tier. Bug caught: a start that waits forever on a health check that never passes, or a
  // failed pull reported in the daemon's 200 progress stream taken as a success.
  test('a start times out, and a failed pull fails the start', async () => {
    const instances = make({ startTimeoutMs: 60 });
    fake.behaviour.health = 'never';
    const instance = await instances.findOrCreate({
      service: 'postgres',
      version: '18',
      projectId: modules.project,
    });
    const timedOut = await errorOf(instances.ensureRunning(instance.id));
    expect((timedOut as Error).message).toBe(
      'Postgres 18 did not start: It was not healthy after 0 s',
    );
    fake.behaviour.pullError = 'manifest unknown';
    fake.images.clear();
    const shared = await instances.findOrCreate({
      service: 'mysql',
      version: '9.7',
      projectId: null,
    });
    const pulled = await errorOf(instances.ensureRunning(shared.id));
    expect((pulled as Error).message).toBe(
      'MySQL 9.7 did not start: Pulling mysql:9.7 failed: manifest unknown',
    );
  });

  // High tier (authorization of what may run). Bug caught: an instance made or started for a
  // service switched off, a version the owner no longer allows, or the wrong isolation.
  test('a switched-off service, an unlisted version and the wrong isolation are refused', async () => {
    const instances = make();
    const instance = await instances.findOrCreate({
      service: 'dragonfly',
      version: '1.38.0',
      projectId: modules.project,
    });
    await modules.settings.updateServiceSettings('dragonfly', { enabled: false });
    try {
      expect(((await errorOf(instances.ensureRunning(instance.id))) as Error).message).toBe(
        'Dragonfly is switched off in Settings > Services',
      );
    } finally {
      await modules.settings.updateServiceSettings('dragonfly', { enabled: true });
    }
    const refused = await Promise.all([
      errorOf(
        instances.findOrCreate({ service: 'postgres', version: '16', projectId: modules.project }),
      ),
      errorOf(
        instances.findOrCreate({ service: 'mysql', version: '9.7', projectId: modules.project }),
      ),
      errorOf(instances.findOrCreate({ service: 'postgres', version: '18', projectId: null })),
      errorOf(instances.findOrCreate({ service: 'redis', version: '7', projectId: null })),
    ]);
    expect(refused.map((error) => (error as Error).message)).toEqual([
      'Postgres 16 is not an allowed version; allow it in Settings > Services',
      'MySQL is shared: its instance has no project',
      'Postgres runs one instance per project: name the project',
      'No service "redis"',
    ]);
    expect(fake.calls.filter((call) => call.endsWith('/start'))).toHaveLength(0);
  });

  // High tier. Bug caught: a fourth service needing more than its definition and one registry line
  // (a name switch somewhere in the lifecycle that only knows the three).
  test('a fourth service runs from its definition alone', async () => {
    const { postgres } = await import('../modules/services/definitions/postgres');
    const fourth: ServiceDefinition = {
      ...postgres,
      name: 'valkey',
      label: 'Valkey',
      repository: 'valkey/valkey',
      tagOf: (version) => `${version}-alpine`,
      defaultVersions: ['8'],
      adminPasswordEnv: 'VALKEY_PASSWORD',
    };
    const instances = make({ extra: fourth });
    const { default: ServiceSetting } = await import('../database/models/ServiceSetting');
    await ServiceSetting.upsert({ service: 'valkey', enabled: true, updatedAt: new Date() });
    const instance = await instances.findOrCreate({
      service: 'valkey',
      version: '8',
      projectId: modules.project,
    });
    expect((await instances.ensureRunning(instance.id)).state).toBe('running');
    expect([...fake.containers.values()][0]?.image).toBe('valkey/valkey:8-alpine');
    expect((await instances.adminTarget(instance.id)).password).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });
});

describe('leases, the idle timer, wipe and reconcile', () => {
  // High tier (lease expiry and the idle timer). Bug caught: an instance stopped under a live lease,
  // a lease that never expires when its heartbeats stop, an idle timer that never starts after the
  // last lease ends, or one that a new lease does not cancel.
  test('the idle timer stops an instance only once no lease holds it', async () => {
    const clock = fakeClock();
    const instances = make({ clock });
    const instance = await instances.findOrCreate({
      service: 'postgres',
      version: '18',
      projectId: modules.project,
    });
    fake.behaviour.health = 'healthy';
    await instances.ensureRunning(instance.id);
    expect((await instances.find(instance.id)).idleStopAt).toBe(
      new Date(30 * 60_000).toISOString(),
    );
    const lease = instances.acquireLease(instance.id, 'session-a');
    expect((await instances.find(instance.id)).idleStopAt).toBeNull();
    clock.advance(60_000);
    expect(lease.heartbeat()).toBe(true);
    clock.advance(60_000);
    expect((await instances.find(instance.id)).leases).toBe(1);
    // the heartbeats stop: the lease expires 90 s after the last, and the idle timer starts
    clock.advance(90_000);
    expect(lease.heartbeat()).toBe(false);
    const idle = await eventually(
      async () => instances.find(instance.id),
      (view) => view.idleStopAt !== null,
    );
    expect([idle.leases, idle.state, idle.idleStopAt]).toEqual([
      0,
      'running',
      new Date(210_000 + 30 * 60_000).toISOString(),
    ]);
    clock.advance(30 * 60_000 - 1);
    expect((await instances.find(instance.id)).state).toBe('running');
    clock.advance(1);
    const stopped = await eventually(
      async () => instances.find(instance.id),
      (view) => view.state === 'stopped',
    );
    expect(stopped.state).toBe('stopped');
    expect([...fake.containers.values()][0]?.status).toBe('exited');
  });

  // High tier (data loss). Bug caught: a wipe under a running session's lease, or a wipe that keeps
  // the volume, so the next start finds the old data.
  test('a wipe is refused under a lease, and removes the container and its volume', async () => {
    const instances = make();
    const instance = await instances.findOrCreate({
      service: 'postgres',
      version: '18',
      projectId: modules.project,
    });
    await instances.ensureRunning(instance.id);
    const lease = instances.acquireLease(instance.id, 'session-a');
    expect(((await errorOf(instances.wipe(instance.id).done)) as Error).message).toBe(
      'A running session holds this instance; wipe it once the session has ended',
    );
    lease.release();
    expect((await instances.wipe(instance.id).done).state).toBe('stopped');
    expect([fake.containers.size, fake.volumes.size]).toEqual([0, 0]);
    // a second wipe is safe, and the next start makes a fresh container and volume
    expect((await instances.wipe(instance.id).done).state).toBe('stopped');
    expect((await instances.ensureRunning(instance.id)).state).toBe('running');
    expect([fake.containers.size, fake.volumes.size]).toEqual([1, 1]);
  });

  // High tier. Bug caught: a hub restart that leaves rows saying running for containers that are
  // gone, misses a container still running (no idle timer, so it never stops), or, with the daemon
  // down, keeps rows reading running.
  test('reconcile adopts running containers, marks lost ones stopped, and fails all when the daemon is down', async () => {
    const before = make();
    const kept = await before.findOrCreate({
      service: 'postgres',
      version: '18',
      projectId: modules.project,
    });
    const gone = await before.findOrCreate({ service: 'mysql', version: '9.7', projectId: null });
    await before.ensureRunning(kept.id);
    await before.ensureRunning(gone.id);
    before.close();
    const goneName = [...fake.containers.keys()].find((name) => name.startsWith('hub-svc-mysql-'));
    fake.containers.delete(goneName ?? '');
    const after = make();
    await after.reconcile();
    const [k, g] = await Promise.all([after.find(kept.id), after.find(gone.id)]);
    expect([k.state, k.idleStopAt === null, g.state]).toEqual(['running', false, 'stopped']);
    const down = make({ socket: '/nowhere/docker.sock' });
    await down.reconcile();
    const failed = await down.find(kept.id);
    expect([
      failed.state,
      failed.failure?.startsWith('The services daemon did not answer'),
    ]).toEqual(['failed', true]);
  });
});
