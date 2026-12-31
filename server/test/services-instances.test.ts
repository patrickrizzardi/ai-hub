import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import { SQL } from 'bun';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { assertProperty } from '../../shared/utils/assertProperty';
import type { ServiceState } from '../../shared/validation/Services';
import { serviceStates, startFailureCause } from '../../shared/validation/Services';
import { serverConfig, withAdmin } from '../database/admin';
import { setRowUpdatePublisher } from '../modules/library/rowUpdated';
import { containerName } from '../modules/services/containers';
import { createDaemon } from '../modules/services/daemon';
import type { DaemonOptions } from '../modules/services/daemon';
import { MYSQL_DATA_MEMORY_MB } from '../modules/services/definitions/mysql';
import { POSTGRES_DATA_MEMORY_MB } from '../modules/services/definitions/postgres';
import { generatePassword } from '../modules/services/definition';
import { STARTING_CEILING_MS } from '../modules/services/definition';
import type { AdminTarget, ServiceDefinition } from '../modules/services/definition';
import type { Clock, Instances, StartHook } from '../modules/services/instances';
import type { InstanceEvent } from '../modules/services/state';
import { fakeClock } from './fakeClock';
import type { FakeClock } from './fakeClock';
import { daemonTime, startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';
import { scratchName } from './template-database';
import { until } from './polling';

/*
 * The services' instance lifecycle (modules/services/instances.ts, state.ts, keeper.ts,
 * registry.ts, daemon.ts) against a real scratch database and a fake Engine API on a unix socket
 * (fakeDaemon.ts), so the daemon client's requests and its reading of the answers are the real
 * ones. High tier throughout: the state machine, the one door's concurrency, failure and timeout,
 * leases and the idle timer, the start hooks and the image mapping all decide what runs, what is
 * stopped and what a project's agent finds on the server.
 */

let db: ScratchDatabase;
let fake: FakeDaemon;
let owner = 0;
let modules: {
  instances: typeof import('../modules/services/instances');
  registry: typeof import('../modules/services/registry');
  settings: typeof import('../modules/services/settings');
  state: typeof import('../modules/services/state');
  startError: typeof import('../modules/services/startError');
  errors: typeof import('../modules/services/errors');
  model: typeof import('../database/models/ServiceInstance').default;
  project: number;
};
const made: Array<Instances> = [];

const make = (
  options: {
    clock?: Clock;
    startTimeoutMs?: number;
    startingCapMs?: number;
    startingCeilingMs?: number;
    recoveryReportMs?: number;
    socket?: string;
    extra?: ServiceDefinition;
    daemon?: DaemonOptions;
    portRange?: { min: number; max: number };
    reconcileRetryMs?: ReadonlyArray<number>;
  } = {},
): Instances => {
  const { registry, createRegistry } = modules.registry;
  const instances = modules.instances.createInstances({
    daemon: createDaemon(options.socket ?? fake.socket, options.daemon),
    registry: createRegistry(
      options.extra === undefined ? registry.list() : [...registry.list(), options.extra],
    ),
    host: 'services-host',
    pollMs: 5,
    startTimeoutMs: options.startTimeoutMs ?? 500,
    ...(options.startingCapMs === undefined ? {} : { startingCapMs: options.startingCapMs }),
    ...(options.startingCeilingMs === undefined
      ? {}
      : { startingCeilingMs: options.startingCeilingMs }),
    ...(options.recoveryReportMs === undefined
      ? {}
      : { recoveryReportMs: options.recoveryReportMs }),
    leaseTtlMs: 90_000,
    reconcileRetryMs: options.reconcileRetryMs ?? [],
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.portRange === undefined ? {} : { portRange: options.portRange }),
  });
  made.push(instances);
  return instances;
};

const postgres18 = (): { service: string; version: string; projectId: number } => ({
  service: 'postgres',
  version: '18',
  projectId: modules.project,
});

const mysql97 = (): { service: string; version: string; projectId: number } => ({
  service: 'mysql',
  version: '9.7',
  projectId: modules.project,
});

const volumeBacked = (): { service: string; version: string; projectId: number } => ({
  service: 'dragonfly',
  version: '1.38.0',
  projectId: modules.project,
});

const errorOf = async (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => null,
    (error: unknown) => error,
  );

const starts = (): number => fake.calls.filter((call) => call.endsWith('/start')).length;

const onlyContainer = (): NonNullable<ReturnType<FakeDaemon['containers']['get']>> => {
  const [container] = [...fake.containers.values()];
  if (container === undefined) throw new Error('no container');
  return container;
};

// The health poll's sleep, in ms: what `make` gives the module as pollMs.
const POLL_MS = 5;

// Moves the fake clock one health poll at a time, as the start's wait reaches each, until `until`
// holds or `attempt` (a promise that never rejects) settles, so a start that times a wait on that
// clock runs through its windows with no real waiting. Answers whether `attempt` settled.
const driveClock = async (
  clock: FakeClock,
  attempt: Promise<unknown>,
  until: () => Promise<boolean>,
): Promise<boolean> => {
  let ended = false;
  const ending = attempt.then(
    () => undefined,
    () => undefined,
  );
  void ending.then(() => {
    ended = true;
  });
  while (!ended && !(await until())) {
    await Promise.race([clock.whenSet(POLL_MS), ending]);
    clock.advance(POLL_MS);
  }
  return ended;
};

const driveToEnd = async (clock: FakeClock, attempt: Promise<unknown>): Promise<void> => {
  await driveClock(clock, attempt, async () => Promise.resolve(false));
};

const driveToRecovery = async (
  clock: FakeClock,
  attempt: Promise<unknown>,
  instances: Instances,
  id: number,
): Promise<Awaited<ReturnType<Instances['find']>>> => {
  await driveClock(clock, attempt, async () => (await instances.find(id)).recovery != null);
  return instances.find(id);
};

// What `read` answers once `done` holds for it, waiting on the work a timer began (a lease ending,
// the idle stop), which runs on its own; the last answer when it never does.
const eventually = async <T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> => {
  let value!: T;
  await until(
    async () => {
      value = await read();
      return done(value);
    },
    { tries: 101, intervalMs: 2, onTimeout: 'false' },
  );
  return value;
};

beforeAll(async () => {
  db = await startScratchDatabase();
  fake = await startFakeDaemon();
  const { default: User } = await import('../database/models/User');
  const { default: Project } = await import('../database/models/Project');
  const user = await User.create({ email: 'svc@test.local', password: 'unused', name: 'svc' });
  owner = user.id;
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
    errors: await import('../modules/services/errors'),
    model: (await import('../database/models/ServiceInstance')).default,
    project: project.id,
  };
  for (const service of ['postgres', 'mysql', 'dragonfly']) {
    await modules.settings.updateServiceSettings(service, { enabled: true }, { callerId: owner });
  }
  await modules.settings.updateServicesSettings({ idleMinutes: 30 });
});

beforeEach(async () => {
  await modules.model.destroy({ where: {} });
  fake.containers.clear();
  fake.volumes.clear();
  fake.calls.length = 0;
  Object.assign(fake.behaviour, {
    health: 'healthy',
    logs: [],
    pullError: null,
    pullBody: null,
    hang: null,
    delay: null,
    fail: null,
  });
});

afterEach(() => {
  for (const instances of made.splice(0)) instances.close();
});

afterAll(async () => {
  await fake.stop();
  await db.stop();
});

describe('the state machine', () => {
  const events = fc.constantFrom<InstanceEvent>(
    'start',
    'restarted',
    'healthy',
    'startFailed',
    'stop',
    'stopped',
    'adopt',
    'lost',
    'unreachable',
  );
  const states = fc.constantFrom<ServiceState>(...serviceStates);

  test('High: an instance walked through any events landing running without a health check or adoption, starting over a live container, stopping a settled one, failing without a reason, or stopped before its container did, or refusing a retried stop, a restarted container’s hooks, an adoption or a start from a settled state', () => {
    const { nextState, InvalidTransition } = modules.state;
    const legalArrivals: Record<
      ServiceState,
      (from: ServiceState, event: InstanceEvent) => boolean
    > = {
      running: (_from, event) => event === 'healthy' || event === 'adopt',
      starting: (from, event) =>
        (event === 'start' && (from === 'stopped' || from === 'failed')) ||
        (event === 'restarted' && from === 'running'),
      stopping: (from, event) =>
        event === 'stop' && (from === 'running' || from === 'starting' || from === 'stopping'),
      failed: (from, event) =>
        (event === 'startFailed' && from === 'starting') ||
        (event === 'unreachable' && from !== 'stopped' && from !== 'failed') ||
        (event === 'lost' && from === 'failed'),
      stopped: (from, event) =>
        (event === 'stopped' && (from === 'stopping' || from === 'failed')) ||
        (event === 'lost' && from !== 'failed'),
    };
    assertProperty(
      fc.property(states, fc.array(events, { maxLength: 30 }), (first, walk) => {
        let state = first;
        for (const event of walk) {
          const mustBeAccepted =
            event === 'adopt' ||
            (event === 'stop' && state === 'stopping') ||
            (event === 'restarted' && state === 'running') ||
            (event === 'start' && (state === 'stopped' || state === 'failed'));
          let landed: ServiceState;
          try {
            landed = nextState(state, event);
          } catch (error) {
            if (mustBeAccepted || !(error instanceof InvalidTransition)) return false;
            continue;
          }
          if (!legalArrivals[landed](state, event)) return false;
          state = landed;
        }
        return true;
      }),
    );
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
  // High tier (concurrency, and what the daemon is asked to run). Bug caught: two callers at once
  // creating two containers or starting one twice; the second caller answered before the health
  // check passed; a container made without its data at the definition's path, on another
  // port than the row's, without the restart policy, or without the definition's health check;
  // a Postgres container without a /dev/shm big enough for parallel queries (Docker's 64 MB ran out
  // under parallel test load and crashed the server).
  test('two callers share one start, and the container is made as the definition says', async () => {
    const instances = make();
    const instance = await instances.findOrCreate(postgres18());
    const [a, b] = await Promise.all([
      instances.ensureRunning(instance.id),
      instances.ensureRunning(instance.id),
    ]);
    expect([a.state, b.state]).toEqual(['running', 'running']);
    expect(fake.calls.filter((call) => call === 'POST /containers/create')).toHaveLength(1);
    expect(starts()).toBe(1);
    // and a third, later, finds it running and starts nothing
    await instances.ensureRunning(instance.id);
    expect(starts()).toBe(1);
    const body = onlyContainer().created as {
      HostConfig: {
        Mounts: Array<{ Type: string; Target: string; TmpfsOptions?: { SizeBytes: number } }>;
        PortBindings: Record<string, Array<{ HostPort: string }>>;
        RestartPolicy: { Name: string };
        ShmSize?: number;
      };
      Healthcheck: { Test: Array<string>; Retries: number };
    };
    expect(body.HostConfig.Mounts).toEqual([
      {
        Type: 'tmpfs',
        Target: '/var/lib/postgresql',
        TmpfsOptions: { SizeBytes: POSTGRES_DATA_MEMORY_MB * 1024 * 1024 },
      },
    ]);
    expect(body.HostConfig.PortBindings).toEqual({ '5432/tcp': [{ HostPort: String(a.port) }] });
    expect(body.HostConfig.RestartPolicy).toEqual({ Name: 'unless-stopped' });
    expect(body.HostConfig.ShmSize).toBe(1024 * 1024 * 1024);
    expect([body.Healthcheck.Test, body.Healthcheck.Retries]).toEqual([
      ['CMD-SHELL', 'pg_isready -U postgres -h 127.0.0.1'],
      3,
    ]);
  });

  test.each([
    [
      'Postgres',
      postgres18,
      POSTGRES_DATA_MEMORY_MB,
      ['fsync=off', 'synchronous_commit=off', 'full_page_writes=off'],
    ],
    [
      'MySQL',
      mysql97,
      MYSQL_DATA_MEMORY_MB,
      [
        '--innodb-flush-log-at-trx-commit=0',
        '--sync-binlog=0',
        '--innodb-doublewrite=OFF',
        '--skip-log-bin',
      ],
    ],
  ])(
    'High (data cleanup): a %s service made durable or on a disk volume stalls the end-of-run drops of every suite on it',
    async (_label, spec, ceilingMb, flags) => {
      const instances = make();
      const instance = await instances.findOrCreate(spec());
      await instances.ensureRunning(instance.id);
      const { Cmd, HostConfig } = onlyContainer().created as {
        Cmd: Array<string>;
        HostConfig: { Mounts: Array<{ Type: string; TmpfsOptions?: { SizeBytes: number } }> };
      };
      expect(Cmd).toEqual(expect.arrayContaining(flags));
      expect(
        HostConfig.Mounts.map(({ Type, TmpfsOptions }) => [Type, TmpfsOptions?.SizeBytes]),
      ).toEqual([['tmpfs', ceilingMb * 1024 * 1024]]);
      expect(fake.volumes.size).toBe(0);
    },
  );

  // High tier (concurrency). Bug caught: the in-flight start not shared, so a second caller queued
  // on the lock starts the broken service again after the first failed (two /start calls, two
  // failures), where it should share the first caller's start and its one failure.
  test('two callers of a start that fails get its one error, from one start', async () => {
    const instances = make();
    fake.behaviour.health = 'unhealthy';
    const instance = await instances.findOrCreate(postgres18());
    const [a, b] = await Promise.all([
      errorOf(instances.ensureRunning(instance.id)),
      errorOf(instances.ensureRunning(instance.id)),
    ]);
    expect(a).toBeInstanceOf(modules.startError.ServiceStartError);
    expect(b).toBe(a);
    expect(starts()).toBe(1);
  });

  // High tier (the instance's admin password, untrusted log text reaching storage and every
  // client). Bug caught: a failed start that loses the container's log lines, leaves the row
  // starting, or leaves the container running for its restart policy to loop; or that stores,
  // pushes or throws a log line carrying the admin password as it is, including when the daemon
  // fails the inspect that reads the password, so nothing could scrub the lines.
  test('a failed start throws and stores the log lines, scrubbed, and stops the container', async () => {
    const instances = make();
    fake.behaviour.health = 'unhealthy';
    fake.behaviour.logs = ['FATAL: bad config', 'started with password ${env:POSTGRES_PASSWORD}'];
    const instance = await instances.findOrCreate(postgres18());
    const error = await errorOf(instances.ensureRunning(instance.id));
    expect(error).toBeInstanceOf(modules.startError.ServiceStartError);
    const scrubbed = [
      'FATAL: bad config',
      'started with password [secret: Postgres admin password]',
    ];
    expect((error as { logLines: Array<string> }).logLines).toEqual(scrubbed);
    const after = await instances.find(instance.id);
    expect(after.state).toBe('failed');
    expect(after.failure).toBe(['Its health check failed', ...scrubbed].join('\n'));
    expect(onlyContainer().status).toBe('exited');
    fake.behaviour.health = 'healthy';
    instances.onStarted(async () => {
      fake.behaviour.fail = { path: /\/json$/, status: 500, message: 'inspect broke' };
      throw new Error('provisioning failed');
    });
    const unread = await errorOf(instances.ensureRunning(instance.id));
    expect([
      (unread as { logLines: Array<string> }).logLines,
      (await instances.find(instance.id)).failure,
    ]).toEqual([[], 'provisioning failed']);
  });

  // High tier. Bug caught: a start that waits forever on a health check that never passes (it ends
  // at the cap, however long the service has been `starting`); a failed pull reported in the
  // daemon's 200 progress stream taken as a success; a progress stream cut short mid-line failing
  // with a bare JSON SyntaxError, or taken as a success.
  test('a start times out, and a failed or broken-off pull fails the start', async () => {
    const clock = fakeClock();
    const instances = make({ clock, startTimeoutMs: 30, startingCapMs: 60 });
    fake.behaviour.health = 'never';
    const instance = await instances.findOrCreate(postgres18());
    const timing = errorOf(instances.ensureRunning(instance.id));
    await driveToEnd(clock, timing);
    const timedOut = await timing;
    expect((timedOut as Error).message).toBe(
      'Postgres 18 did not start: It was still starting after 0.06 s, the longest the hub waits',
    );
    fake.behaviour.pullError = 'manifest unknown';
    fake.images.clear();
    const mysql = await instances.findOrCreate({
      service: 'mysql',
      version: '9.7',
      projectId: modules.project,
    });
    const pulled = await errorOf(instances.ensureRunning(mysql.id));
    expect((pulled as Error).message).toBe(
      'MySQL 9.7 did not start: Pulling mysql:9.7 failed: manifest unknown',
    );
    fake.behaviour.pullBody = '{"status":"Pulling"}\n{"status":"Downlo';
    const broken = await errorOf(instances.ensureRunning(mysql.id));
    expect((broken as Error).message).toBe(
      'MySQL 9.7 did not start: Pulling mysql:9.7 ended without the image',
    );
  });

  // High tier (a database must not be killed while it does legitimate start-up work). Bug caught: a
  // start that gave up at the 60 s window on a Postgres replaying its log after a crash and
  // stopped it mid-recovery, so every retry began the recovery again; the recovering state never
  // reaching the instance's view or its pushes; the log tail being only the health check's own
  // probes (Postgres writes two FATAL lines a second while it recovers); the admin password
  // reaching a pushed or stored log line.
  test('a container still starting past the window is kept, shows a scrubbed recovery, and ends healthy', async () => {
    const pushed: Array<unknown> = [];
    setRowUpdatePublisher((_user, message) => pushed.push(message));
    try {
      const clock = fakeClock();
      const instances = make({
        clock,
        startTimeoutMs: 30,
        startingCapMs: 5000,
        recoveryReportMs: 5,
      });
      fake.behaviour.health = 'never';
      const probe =
        '2026-11-12 23:01:38.785 UTC [2749] FATAL:  the database system is not yet accepting connections';
      fake.behaviour.logs = [
        ...Array.from({ length: 60 }, () => probe),
        '2026-11-12 23:01:38.961 UTC [32] LOG:  redo in progress, elapsed time: 90.00 s, current LSN: 0/F3ED00B0 for ${env:POSTGRES_PASSWORD}',
        ...Array.from({ length: 60 }, () => probe),
      ];
      const instance = await instances.findOrCreate(postgres18());
      const done = instances.ensureRunning(instance.id);
      const recovering = await driveToRecovery(clock, errorOf(done), instances, instance.id);
      expect(recovering.state).toBe('starting');
      expect(recovering.recovery?.logLines).toEqual([
        '2026-11-12 23:01:38.961 UTC [32] LOG:  redo in progress, elapsed time: 90.00 s, current LSN: 0/F3ED00B0 for [secret: Postgres admin password]',
      ]);
      expect(recovering.recovery?.elapsedMs).toBeGreaterThanOrEqual(30);
      expect(Number.isNaN(Date.parse(recovering.recovery?.since ?? ''))).toBe(false);
      expect(fake.calls.some((call) => call.endsWith('/stop'))).toBe(false);
      onlyContainer().health = 'healthy';
      await driveToEnd(clock, errorOf(done));
      const running = await done;
      expect([running.state, running.recovery, starts()]).toEqual(['running', null, 1]);
      expect(onlyContainer().status).toBe('running');
      const rows = await eventually(
        async () =>
          pushed.filter(
            (message) => (message as { kind?: string }).kind === 'serviceInstance',
          ) as Array<{ row: { state: string; recovery?: { logLines: Array<string> } | null } }>,
        (all) => all.at(-1)?.row.state === 'running',
      );
      // pushed while starting with the recovery, and last as running without one
      expect(
        rows.some(
          (m) => m.row.state === 'starting' && (m.row.recovery?.logLines.length ?? 0) === 1,
        ),
      ).toBe(true);
      expect(rows.at(-1)?.row.recovery ?? null).toBeNull();
      const password = onlyContainer().env.find((entry) => entry.startsWith('POSTGRES_PASSWORD='));
      expect(password).toBeDefined();
      expect(JSON.stringify(rows)).not.toContain((password ?? '').split('=')[1] ?? '');
    } finally {
      setRowUpdatePublisher(() => undefined);
    }
  });

  // High tier (the end of a wait that may now last minutes). Bug caught: the longer wait turning
  // into no limit, or into a pass over a container the daemon says is dead: a container still
  // starting at the cap, one that exits while it recovers, and one the daemon reports unhealthy
  // must each fail the start and be stopped; the failure keeps the recovery's log lines without
  // the probe noise.
  test('a container that is still starting at the cap, exits, or turns unhealthy fails the start and is stopped', async () => {
    const clock = fakeClock();
    const instances = make({ clock, startTimeoutMs: 20, startingCapMs: 150, recoveryReportMs: 5 });
    fake.behaviour.health = 'never';
    const probe = '2026-11-12 23:01:38.785 UTC [2749] FATAL:  the database system is starting up';
    // an earlier failed statement: its error names a constraint, and the lines after it carry what
    // a project sent, which a start's lines must never show
    const duplicate = 'ERROR:  duplicate key value violates unique constraint "users_email_key"';
    fake.behaviour.logs = [
      duplicate,
      'DETAIL:  Key (email)=(someone@example.test) already exists.',
      "STATEMENT:  INSERT INTO users (email) VALUES ('someone@example.test')",
      ...Array.from({ length: 80 }, () => probe),
      'LOG:  redo in progress',
    ];
    const instance = await instances.findOrCreate(postgres18());
    const capping = errorOf(instances.ensureRunning(instance.id));
    await driveToEnd(clock, capping);
    const capped = await capping;
    expect((capped as Error).message).toBe(
      'Postgres 18 did not start: It was still starting after 0.15 s, the longest the hub waits',
    );
    // the Services page explains this failure on its own, reading its first line
    expect(startFailureCause((await instances.find(instance.id)).failure ?? '')).toBe('cap');
    expect((capped as { logLines: Array<string> }).logLines).toEqual([
      duplicate,
      'LOG:  redo in progress',
    ]);
    expect([onlyContainer().status, (await instances.find(instance.id)).state]).toEqual([
      'exited',
      'failed',
    ]);
    for (const [change, reason, cause] of [
      [() => (onlyContainer().status = 'exited'), 'Its container exited', 'exited'],
      [() => (onlyContainer().health = 'unhealthy'), 'Its health check failed', 'other'],
    ] as const) {
      const attempt = errorOf(instances.ensureRunning(instance.id));
      await driveToRecovery(clock, attempt, instances, instance.id);
      change();
      await driveToEnd(clock, attempt);
      expect(((await attempt) as Error).message).toBe(`Postgres 18 did not start: ${reason}`);
      expect(onlyContainer().status).toBe('exited');
      expect(startFailureCause((await instances.find(instance.id)).failure ?? '')).toBe(cause);
    }
  });

  // Runs a start on a container that never turns healthy, with a log that moves every 20 ms of the
  // fake clock until `logMovesUntilMs` after the start, and goes healthy at `healthyAtMs` (never
  // when null). Answers how the start ended and whether the daemon was asked to stop the container.
  const recoveryRun = async (options: {
    startingCapMs: number;
    startingCeilingMs: number;
    logMovesUntilMs: number;
    healthyAtMs: number | null;
  }): Promise<{ ended: unknown; stopped: boolean; state: string; failure: string | null }> => {
    const clock = fakeClock();
    const instances = make({
      clock,
      startTimeoutMs: 20,
      startingCapMs: options.startingCapMs,
      startingCeilingMs: options.startingCeilingMs,
      recoveryReportMs: 5,
    });
    fake.behaviour.health = 'never';
    const instance = await instances.findOrCreate(postgres18());
    const began = clock.now();
    const attempt = errorOf(instances.ensureRunning(instance.id));
    await driveClock(clock, attempt, async () => {
      const elapsed = clock.now() - began;
      fake.behaviour.logs = [
        `LOG:  redo in progress, step ${Math.floor(Math.min(elapsed, options.logMovesUntilMs) / 20)}`,
      ];
      if (options.healthyAtMs !== null && elapsed >= options.healthyAtMs) {
        const [container] = [...fake.containers.values()];
        if (container !== undefined) container.health = 'healthy';
      }
      return Promise.resolve(false);
    });
    const ended = await attempt;
    const view = await instances.find(instance.id);
    return {
      ended,
      stopped: fake.calls.some((call) => call.endsWith('/stop')),
      state: view.state,
      failure: view.failure,
    };
  };

  // High tier (a database must not be killed while it does legitimate start-up work). Bug caught: a
  // start that stopped a database at the 10 minute cap while its log still showed the replay moving,
  // so a replay needing longer began again from zero on every start and could never finish through
  // the hub.
  test('a recovery whose log keeps moving is waited for past the cap and ends healthy', async () => {
    const run = await recoveryRun({
      startingCapMs: 150,
      startingCeilingMs: 100_000,
      logMovesUntilMs: 1000,
      healthyAtMs: 800,
    });
    expect([run.ended, run.state, run.stopped, onlyContainer().status]).toEqual([
      null,
      'running',
      false,
      'running',
    ]);
  });

  // High tier. Bug caught: the wait made endless by the log moving: a log that moved and then stood
  // still for the cap, and one that never stops moving, must each fail the start visibly with its
  // own reason and stop the container, so neither waits forever.
  test('a recovery whose log stands still for the cap fails the start and is stopped', async () => {
    const stalled = await recoveryRun({
      startingCapMs: 150,
      startingCeilingMs: 100_000,
      logMovesUntilMs: 300,
      healthyAtMs: null,
    });
    expect((stalled.ended as Error).message).toBe(
      'Postgres 18 did not start: It was still starting, and its log showed nothing new for 0.15 s',
    );
    expect([stalled.stopped, onlyContainer().status]).toEqual([true, 'exited']);
    expect(stalled.failure).toContain('still starting, and its log showed nothing new');
  });

  test('a recovery whose log never stops moving fails the start at the ceiling and is stopped', async () => {
    const ceiling = await recoveryRun({
      startingCapMs: 150,
      startingCeilingMs: 600,
      logMovesUntilMs: 100_000,
      healthyAtMs: null,
    });
    expect((ceiling.ended as Error).message).toBe(
      'Postgres 18 did not start: It was still starting after 0.6 s, the longest the hub waits',
    );
    expect([ceiling.stopped, onlyContainer().status]).toEqual([true, 'exited']);
  });

  // High tier (the lifecycle's lock, and a database's data). Bug caught: the owner's Stop on a
  // recovering instance queued behind the start's lock until the 10 minute cap, so it did nothing
  // visible for minutes; or the stop that cut the start short marked the instance failed, wiped
  // its volume, or left the container running; or the start's callers were left waiting.
  test('a stop while a start shows a recovery ends the start at once and stops the instance, its data kept', async () => {
    const clock = fakeClock();
    const instances = make({
      clock,
      startTimeoutMs: 20,
      startingCapMs: 60_000,
      recoveryReportMs: 5,
    });
    fake.behaviour.health = 'never';
    fake.behaviour.logs = ['LOG:  redo in progress'];
    const instance = await instances.findOrCreate(volumeBacked());
    const attempt = errorOf(instances.ensureRunning(instance.id));
    // a second caller that joins the start gets its ending too
    const joined = errorOf(instances.ensureRunning(instance.id));
    await driveToRecovery(clock, attempt, instances, instance.id);
    const stopped = await instances.stop(instance.id).done;
    expect([stopped.state, stopped.failure, stopped.recovery]).toEqual(['stopped', null, null]);
    // a stopped start is not a failed one (services_start's cooldown reads the code)
    for (const error of [await attempt, await joined]) {
      expect(error).toBeInstanceOf(modules.errors.ServicesError);
      expect(error).not.toBeInstanceOf(modules.startError.ServiceStartError);
      expect((error as Error).message).toBe(
        'Dragonfly 1.38.0 did not start: It was stopped while it was starting',
      );
      expect((error as { code: string }).code).toBe('startStopped');
    }
    expect([onlyContainer().status, fake.volumes.size]).toEqual(['exited', 1]);
  });

  // High tier (a database's container and its row at the hub's shutdown). Bug caught: the module's
  // close during a start in flight writing the row failed and stopping the container the start had
  // brought up healthy, so a hub restart took a working database down.
  test('the close during a start leaves the row starting and the container running, and the next reconcile adopts it', async () => {
    const clock = fakeClock();
    const instances = make({
      clock,
      startTimeoutMs: 20,
      startingCapMs: 60_000,
      recoveryReportMs: 5,
    });
    fake.behaviour.health = 'never';
    fake.behaviour.logs = ['LOG:  redo in progress'];
    const instance = await instances.findOrCreate(volumeBacked());
    const attempt = errorOf(instances.ensureRunning(instance.id));
    await driveToRecovery(clock, attempt, instances, instance.id);
    instances.close();
    const error = await attempt;
    expect(error).toBeInstanceOf(modules.errors.ServicesError);
    expect(error).not.toBeInstanceOf(modules.startError.ServiceStartError);
    expect((error as { code?: string }).code).toBeUndefined();
    expect((error as Error).message).toBe(
      'Dragonfly 1.38.0 did not start: The services module has closed',
    );
    const row = await modules.model.findByPk(instance.id);
    expect([row?.state, row?.failure, onlyContainer().status]).toEqual([
      'starting',
      null,
      'running',
    ]);
    expect(fake.calls.some((call) => call.endsWith('/stop'))).toBe(false);
    onlyContainer().health = 'healthy';
    const after = make();
    await after.reconcile();
    const view = await eventually(
      async () => after.find(instance.id),
      (found) => found.state === 'running' && found.startedAt !== null,
    );
    expect([view.state, view.startedAt === null]).toEqual(['running', false]);
  });

  // Medium (the Services page's Recovering tag). Bug caught: the recovery staying set through the
  // start hooks after the health check passed, so the row read Recovering (with its clock) for as
  // long as a hook ran, up to its 60 s.
  test('the recovery is dropped and pushed when the health check passes, before the start hooks end', async () => {
    const pushed: Array<unknown> = [];
    setRowUpdatePublisher((_user, message) => pushed.push(message));
    try {
      const clock = fakeClock();
      const instances = make({
        clock,
        startTimeoutMs: 30,
        startingCapMs: 5000,
        recoveryReportMs: 5,
      });
      let releaseHook = (): void => undefined;
      instances.onStarted(
        async () =>
          new Promise<void>((resolve) => {
            releaseHook = resolve;
          }),
      );
      fake.behaviour.health = 'never';
      fake.behaviour.logs = ['LOG:  redo in progress'];
      const instance = await instances.findOrCreate(postgres18());
      const done = instances.ensureRunning(instance.id);
      await driveToRecovery(clock, errorOf(done), instances, instance.id);
      onlyContainer().health = 'healthy';
      let inHooks = await instances.find(instance.id);
      for (let i = 0; i < 400 && inHooks.recovery !== null; i += 1) {
        await Promise.race([clock.whenSet(POLL_MS), Bun.sleep(2)]);
        clock.advance(POLL_MS);
        inHooks = await instances.find(instance.id);
      }
      expect([inHooks.state, inHooks.recovery]).toEqual(['starting', null]);
      const last = await eventually(
        async () =>
          pushed.filter(
            (message) => (message as { kind?: string }).kind === 'serviceInstance',
          ) as Array<{ row: { state: string; recovery?: unknown } }>,
        (all) => all.at(-1)?.row.recovery === null,
      );
      expect([last.at(-1)?.row.state, last.at(-1)?.row.recovery ?? null]).toEqual([
        'starting',
        null,
      ]);
      releaseHook();
      expect((await done).state).toBe('running');
    } finally {
      setRowUpdatePublisher(() => undefined);
    }
  });

  // High tier (the lifecycle's lock, and the data a wipe deletes). Bug caught: a wipe or a removal of
  // a recovering instance queued behind the start's lock for up to the 10 minute cap (here a minute,
  // so the test times out).
  test('a wipe or removal while a start shows a recovery ends the start at once and deletes the data', async () => {
    const clock = fakeClock();
    const instances = make({
      clock,
      startTimeoutMs: 20,
      startingCapMs: 60_000,
      recoveryReportMs: 5,
    });
    fake.behaviour.health = 'never';
    const wiped = await instances.findOrCreate(volumeBacked());
    const removed = await instances.findOrCreate(volumeBacked());
    const attempts = [wiped, removed].map(async ({ id }) => errorOf(instances.ensureRunning(id)));
    for (const [index, { id }] of [wiped, removed].entries()) {
      await driveToRecovery(clock, attempts[index] as Promise<unknown>, instances, id);
    }
    const view = await instances.wipe(wiped.id).done;
    await instances.remove(removed.id, async () => Promise.resolve());
    expect([view.state, view.recovery, view.wipedAt === null]).toEqual(['stopped', null, false]);
    for (const attempt of attempts) {
      expect(((await attempt) as { code: string }).code).toBe('startStopped');
    }
    expect([fake.containers.size, fake.volumes.size]).toEqual([0, 0]);
  });

  // High tier (a lease's session keeps its start). Bug caught: a wipe or removal that a lease
  // refuses still ending the start of the session that holds it, so a refused owner click kills the
  // agent's start with "stopped while it was starting".
  test('a wipe or removal a lease refuses leaves the recovering start running', async () => {
    const clock = fakeClock();
    const instances = make({
      clock,
      startTimeoutMs: 20,
      startingCapMs: 60_000,
      recoveryReportMs: 5,
    });
    fake.behaviour.health = 'never';
    const instance = await instances.findOrCreate(postgres18());
    const lease = instances.acquireLease(instance.id, 'session-a');
    const attempt = errorOf(instances.ensureRunning(instance.id));
    await driveToRecovery(clock, attempt, instances, instance.id);
    // both queue behind the start's lock, which they must not end: the lease refuses them
    const wipeRefused = errorOf(instances.wipe(instance.id).done);
    const removeRefused = errorOf(instances.remove(instance.id, async () => Promise.resolve()));
    let pollsLeft = 3;
    const ended = await driveClock(clock, attempt, async () => --pollsLeft < 0);
    expect(ended).toBe(false);
    const stillStarting = await instances.find(instance.id);
    expect([stillStarting.state, stillStarting.recovery === null]).toEqual(['starting', false]);
    // the start ends only with the owner's Stop (no lease check), after which the queued ones run
    const stopped = instances.stop(instance.id).done;
    expect(((await attempt) as { code: string }).code).toBe('startStopped');
    await stopped;
    expect([(await wipeRefused) instanceof Error, (await removeRefused) instanceof Error]).toEqual([
      true,
      true,
    ]);
    lease.release();
    expect(await modules.model.count({ where: { id: instance.id } })).toBe(1);
  });

  // High tier (a data volume's admin access). Bug caught: a container made before the start period
  // changed keeping its old health window, which flips it to unhealthy in the middle of a recovery
  // the cap allows; and making it again with a new password, which the data volume does not hold,
  // locking the hub out of the database.
  test('a stopped container made with an older health window is made again over its volume with its password', async () => {
    const instances = make();
    const instance = await instances.findOrCreate(volumeBacked());
    await instances.ensureRunning(instance.id);
    await instances.stop(instance.id).done;
    const before = onlyContainer();
    const password = before.env.find((entry) => entry.startsWith('DFLY_requirepass='));
    (before.created as { Healthcheck: { StartPeriod: number } }).Healthcheck.StartPeriod =
      120_000 * 1e6;
    await instances.ensureRunning(instance.id);
    const after = onlyContainer();
    expect([
      after.id === before.id,
      fake.calls.filter((call) => call === 'POST /containers/create'),
      after.env.find((entry) => entry.startsWith('DFLY_requirepass=')) === password,
      after.volume === before.volume,
      (after.created as { Healthcheck: { StartPeriod: number } }).Healthcheck.StartPeriod,
      (await instances.find(instance.id)).state,
    ]).toEqual([
      false,
      ['POST /containers/create', 'POST /containers/create'],
      true,
      true,
      STARTING_CEILING_MS * 1e6,
      'running',
    ]);
  });

  const giveVolume = (target: string): { name: string; volume: string } => {
    const before = onlyContainer();
    const volume = `${before.name}-data`;
    before.volume = volume;
    fake.volumes.add(volume);
    (before.created as { HostConfig: { Mounts: Array<unknown> } }).HostConfig.Mounts = [
      { Type: 'volume', Source: volume, Target: target },
    ];
    return { name: before.name, volume };
  };

  const mountTypesAndVolumes = (): [string, Array<string>, Array<string>] => [
    onlyContainer().id,
    (
      onlyContainer().created as { HostConfig: { Mounts: Array<{ Type: string }> } }
    ).HostConfig.Mounts.map((mount) => mount.Type),
    [...fake.volumes],
  ];

  const volumeBackedMemoryServices = [
    ['Postgres', postgres18, '/var/lib/postgresql'],
    ['MySQL', mysql97, '/var/lib/mysql'],
  ] as const;

  test.each(volumeBackedMemoryServices)(
    'Medium: a volume-backed %s container, stopped or still running, is made again on tmpfs at the next start and its volume is removed',
    async (_label, spec, target) => {
      const instances = make();
      const instance = await instances.findOrCreate(spec());
      await instances.ensureRunning(instance.id);
      await instances.stop(instance.id).done;
      giveVolume(target);
      const stoppedId = onlyContainer().id;
      await instances.ensureRunning(instance.id);
      const [stoppedAfterId, stoppedMounts, stoppedVolumes] = mountTypesAndVolumes();
      expect([stoppedAfterId === stoppedId, stoppedMounts, stoppedVolumes]).toEqual([
        false,
        ['tmpfs'],
        [],
      ]);

      giveVolume(target);
      const runningId = onlyContainer().id;
      expect(onlyContainer().status).toBe('running');
      await instances.ensureRunning(instance.id);
      const [runningAfterId, runningMounts, runningVolumes] = mountTypesAndVolumes();
      expect([runningAfterId === runningId, runningMounts, runningVolumes]).toEqual([
        false,
        ['tmpfs'],
        [],
      ]);
      expect(onlyContainer().status).toBe('running');
    },
  );

  test.each(volumeBackedMemoryServices)(
    "Medium: the hub's start makes a running volume-backed %s container again on tmpfs",
    async (_label, spec, target) => {
      const instances = make();
      const instance = await instances.findOrCreate(spec());
      await instances.ensureRunning(instance.id);
      const { volume } = giveVolume(target);
      const beforeId = onlyContainer().id;
      instances.close();
      const after = make();
      await after.reconcile();
      const view = await eventually(
        async () => after.find(instance.id),
        (found) => onlyContainer().id !== beforeId && found.state === 'running',
      );
      expect([view.state, mountTypesAndVolumes()[1], fake.volumes.has(volume)]).toEqual([
        'running',
        ['tmpfs'],
        false,
      ]);
    },
  );

  // A stopped volume-backed instance whose container was made with an older health window: its admin
  // password entry, its container's name and its volume's.
  const staleInstance = async (): Promise<{ id: number; password: string; name: string }> => {
    const instances = make();
    const instance = await instances.findOrCreate(volumeBacked());
    await instances.ensureRunning(instance.id);
    await instances.stop(instance.id).done;
    const before = onlyContainer();
    (before.created as { Healthcheck: { StartPeriod: number } }).Healthcheck.StartPeriod =
      120_000 * 1e6;
    const password = before.env.find((entry) => entry.startsWith('DFLY_requirepass=')) ?? '';
    return { id: instance.id, password, name: before.name };
  };

  // High tier (a data volume's admin access: the admin password lives only in the container).
  // Bug caught: a replacement cut short after the old container was removed and before the new one
  // existed, so the password was in no container and the next start made a new one, which a data
  // directory that already exists ignores, locking the hub out until a wipe. Each replacement call
  // is either refused (the daemon did not do it) or outlived by the start's deadline (the daemon
  // did it, the start went no further), which leave different half-done states; between the
  // interrupted start and the next one, which a fresh module makes as after a hub restart, some
  // container must hold the password, and the next start must end on it, over the same volume,
  // with one container left. Eight cases, four calls by those two outcomes, past the tripwire
  // because the four calls leave four distinct half-done states between them, and each case pins the
  // order of one call inside the replacement: a removal moved ahead of the create is caught only by
  // the volume and create cases.
  test.each([
    ['rename aside', 'refused', /\/rename$/],
    ['rename aside', 'cut off', /\/rename$/],
    ['volume create', 'refused', /^\/volumes\/create$/],
    ['volume create', 'cut off', /^\/volumes\/create$/],
    ['container create', 'refused', /^\/containers\/create$/],
    ['container create', 'cut off', /^\/containers\/create$/],
    ['old container removal', 'refused', /-replaced$/],
    ['old container removal', 'cut off', /-replaced$/],
  ])(
    'a replacement whose %s is %s keeps the admin password for the next start',
    async (_step, how, path) => {
      const { id, password, name } = await staleInstance();
      const volume = onlyContainer().volume;
      if (how === 'refused') {
        fake.behaviour.fail = { path, status: 500, message: 'the daemon broke' };
      } else {
        fake.behaviour.delay = { path, ms: 150 };
      }
      const interrupted = await errorOf(
        make({ startTimeoutMs: how === 'refused' ? 500 : 50 }).ensureRunning(id),
      );
      const holders = [...fake.containers.values()].filter((each) => each.env.includes(password));
      Object.assign(fake.behaviour, { fail: null, delay: null });
      const view = await make().ensureRunning(id);
      const after = onlyContainer();
      expect([
        interrupted instanceof modules.startError.ServiceStartError,
        holders.length > 0,
        view.state,
        [...fake.containers.keys()],
        after.env.includes(password),
        [after.volume === volume, fake.volumes.size],
        (after.created as { Healthcheck: { StartPeriod: number } }).Healthcheck.StartPeriod,
      ]).toEqual([true, true, 'running', [name], true, [true, 1], STARTING_CEILING_MS * 1e6]);
    },
  );

  // High tier (data a wipe must delete). Bug caught: a wipe after a replacement was cut short
  // leaving the old container aside, whose volume the daemon then refuses to remove while that
  // container uses it, so the wipe fails and the data stays.
  test('a wipe after a replacement cut short removes the container left aside and the volume', async () => {
    const { id } = await staleInstance();
    fake.behaviour.fail = { path: /^\/containers\/create$/, status: 500, message: 'broke' };
    await errorOf(make().ensureRunning(id));
    fake.behaviour.fail = null;
    const wiped = await make().wipe(id).done;
    expect([wiped.state, fake.containers.size, fake.volumes.size]).toEqual(['stopped', 0, 0]);
  });

  // High tier (data a wipe must delete). Bug caught: a wipe whose volume removal fails, after its
  // containers (which hold the admin password) are gone, left the old data with no marker, so the
  // next start made a container with a new password over it and failed with an authentication
  // error, or looked like a fresh instance.
  test('a wipe whose volume removal fails shows failed, and no start puts a new password over the old data', async () => {
    const instances = make();
    const instance = await instances.findOrCreate(volumeBacked());
    await instances.ensureRunning(instance.id);
    fake.behaviour.fail = { path: /^\/volumes\//, status: 500, message: 'volume is in use' };
    expect(((await errorOf(instances.wipe(instance.id).done)) as Error).message).toContain(
      'volume is in use',
    );
    const failed = await instances.find(instance.id);
    expect([failed.state, failed.failure, failed.wipedAt]).toEqual([
      'failed',
      expect.stringContaining('The wipe did not finish'),
      null,
    ]);
    const refused = (await errorOf(instances.ensureRunning(instance.id))) as Error;
    expect([refused.message, fake.containers.size, fake.volumes.size]).toEqual([
      expect.stringContaining('The wipe did not finish'),
      0,
      1,
    ]);
    fake.behaviour.fail = null;
    const wiped = await instances.wipe(instance.id).done;
    expect([wiped.state, wiped.failure, wiped.wipedAt !== null, fake.volumes.size]).toEqual([
      'stopped',
      null,
      true,
      0,
    ]);
    const started = await instances.ensureRunning(instance.id);
    expect([started.state, fake.containers.size, fake.volumes.size]).toEqual(['running', 1, 1]);
  });

  // High tier (the daemon's health check against the hub's wait). Bug caught: a definition whose
  // start period is shorter than the hub's cap, so the daemon reports the container unhealthy
  // three probes later and the start fails while the service is still legitimately starting
  // (measured on Postgres 18.7: unhealthy at 124 s of a 126 s recovery with a 120 s period).
  test("every definition gives its health check the hub's cap as its start period", async () => {
    const { registry } = modules.registry;
    expect(registry.list().map((each) => [each.name, each.healthcheck.startPeriodMs])).toEqual(
      registry.list().map((each) => [each.name, STARTING_CEILING_MS]),
    );
  });

  // High tier (data integrity: no database container left running behind a failed row). Bug caught:
  // a container start the hub gave up on (its call timed out) still carried out by the daemon after
  // the failed start's stop found nothing running, leaving a running container behind a failed row.
  test('a start the hub timed out on is finished by the daemon before the failed start stops it', async () => {
    const instances = make({ startTimeoutMs: 1000, daemon: { callTimeoutMs: 20 } });
    const instance = await instances.findOrCreate(postgres18());
    let release = (): void => undefined;
    let reachedStart = (): void => undefined;
    const reached = new Promise<void>((resolve) => {
      reachedStart = resolve;
    });
    fake.behaviour.hold = {
      path: /\/start$/,
      until: new Promise<void>((resolve) => {
        release = resolve;
      }),
      reached: reachedStart,
    };
    const failed = errorOf(instances.ensureRunning(instance.id));
    await reached;
    await Bun.sleep(60);
    release();
    expect(((await failed) as Error).message).toContain('did not answer POST');
    expect([onlyContainer().status, (await instances.find(instance.id)).state]).toEqual([
      'exited',
      'failed',
    ]);
  });

  // High tier (liveness of the lock every action takes). Bug caught: a daemon call or a start hook
  // that never answers holding the instance's lock forever, so every later start dedups onto the
  // hung one and no stop gets through; an answer read whole however large it is; a close (the
  // hub shutting down) leaving an image pull running for up to its ten minutes under the lock.
  test('a hung daemon or hook fails the start in time and frees the lock; answers are capped', async () => {
    const instances = make({
      startTimeoutMs: 100,
      daemon: { callTimeoutMs: 50, abandonedSettleMs: 50 },
    });
    const instance = await instances.findOrCreate(postgres18());
    fake.behaviour.hang = /\/start$/;
    const hung = await errorOf(instances.ensureRunning(instance.id));
    expect((hung as Error).message).toBe(
      'Postgres 18 did not start: The services daemon did not answer POST /containers/:name/start within 0.05 s'.replace(
        ':name',
        onlyContainer().name,
      ),
    );
    expect((await instances.stop(instance.id).done).state).toBe('stopped');
    fake.behaviour.hang = null;
    instances.onStarted(async () => new Promise<void>(() => undefined));
    const hook = await errorOf(instances.ensureRunning(instance.id));
    expect([(hook as Error).message, (await instances.find(instance.id)).state]).toEqual([
      'Postgres 18 did not start: Its start hooks did not finish within 0.1 s',
      'failed',
    ]);
    const small = createDaemon(fake.socket, { maxBodyBytes: 64 });
    expect(
      ((await errorOf(small.listContainers('ai-hub.service-instance'))) as Error).message,
    ).toBe("GET /containers/json: the daemon's answer ran past 64 bytes");
    fake.images.clear();
    fake.behaviour.hang = /^\/images\/create$/;
    const pulling = errorOf(instances.ensureRunning(instance.id));
    await eventually(
      async () => fake.calls.includes('POST /images/create'),
      (seen) => seen,
    );
    instances.close();
    expect(((await pulling) as Error).message).toBe(
      'Postgres 18 did not start: The services module has closed',
    );
  });

  // High tier (what runs in the daemon after a start has failed). Bug caught: a start whose
  // deadline passes while a daemon call is in flight carrying on once that call answers (the
  // create, then a start sent after the failed start's stop), so a container runs under its
  // restart policy behind a failed row with no idle timer; its reason saying it was not healthy
  // when the start never got past making its container.
  test('a deadline that passes during the create leaves no container running, and its stop is the last call', async () => {
    const instances = make({ startTimeoutMs: 50 });
    const instance = await instances.findOrCreate(postgres18());
    fake.behaviour.delay = { path: /^\/containers\/create$/, ms: 150 };
    const error = await errorOf(instances.ensureRunning(instance.id));
    await eventually(
      async () => fake.containers.size,
      (made) => made === 1,
    );
    // a start the abandoned work still sent would follow the create's answer at once
    await Bun.sleep(20);
    expect([
      (error as Error).message,
      onlyContainer().status,
      fake.calls.at(-1),
      (await instances.find(instance.id)).state,
    ]).toEqual([
      'Postgres 18 did not start: Its container was not up after 0.05 s',
      'created',
      `POST /containers/${onlyContainer().name}/stop`,
      'failed',
    ]);
  });

  // High tier (authorization of what may run). Bug caught: an instance made or started for a
  // service switched off, a version the owner no longer allows, or a service not in the catalog.
  test('a switched-off service, an unlisted version and an unknown service are refused', async () => {
    const instances = make();
    const instance = await instances.findOrCreate({
      service: 'dragonfly',
      version: '1.38.0',
      projectId: modules.project,
    });
    await modules.settings.updateServiceSettings(
      'dragonfly',
      { enabled: false },
      { callerId: owner },
    );
    try {
      expect(((await errorOf(instances.ensureRunning(instance.id))) as Error).message).toBe(
        'Dragonfly is switched off in Settings › Services',
      );
    } finally {
      await modules.settings.updateServiceSettings(
        'dragonfly',
        { enabled: true },
        { callerId: owner },
      );
    }
    const refused = await Promise.all([
      errorOf(
        instances.findOrCreate({ service: 'postgres', version: '16', projectId: modules.project }),
      ),
      errorOf(
        instances.findOrCreate({ service: 'redis', version: '7', projectId: modules.project }),
      ),
    ]);
    expect(refused.map((error) => (error as Error).message)).toEqual([
      'Postgres 16 is not an allowed version; allow it in Settings › Services',
      'No service "redis"',
    ]);
    expect(starts()).toBe(0);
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
    expect(onlyContainer().image).toBe('valkey/valkey:8-alpine');
    expect((await instances.adminTarget(instance.id)).password).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  // High tier (data integrity of the port column). Bug caught: two callers making the same
  // instance at once answered with a unique-violation 500 or two rows, instead of the one row; a
  // full port range answered with a constraint error instead of the plain 409 refusal.
  test('two callers make one instance, and a full port range is refused', async () => {
    const instances = make({ portRange: { min: 20_500, max: 20_500 } });
    const [a, b] = await Promise.all([
      instances.findOrCreate(postgres18()),
      instances.findOrCreate(postgres18()),
    ]);
    expect([a.id, a.port]).toEqual([b.id, 20_500]);
    expect(await modules.model.count()).toBe(1);
    const full = await errorOf(
      instances.findOrCreate({ service: 'mysql', version: '9.7', projectId: modules.project }),
    );
    expect(full).toBeInstanceOf(modules.errors.ServicesError);
    expect([(full as Error).message, (full as { kind: string }).kind]).toEqual([
      'Every service port is taken',
      'conflict',
    ]);
  });
});

describe('start hooks', () => {
  // High tier. Bug caught: a start hook's failure (a project's user not made) swallowed, so the
  // instance reads running and the agent's turn runs against a server without its user; an error
  // with no message stored as an empty failure, so the failed row says nothing of why.
  test('a hook that throws fails the start', async () => {
    const instances = make();
    instances.onStarted(async () => {
      throw new Error('provisioning shop failed');
    });
    const instance = await instances.findOrCreate(postgres18());
    const error = await errorOf(instances.ensureRunning(instance.id));
    expect((error as Error).message).toBe('Postgres 18 did not start: provisioning shop failed');
    expect((await instances.find(instance.id)).failure).toBe('provisioning shop failed');
    const blank = make();
    blank.onStarted(async () => {
      throw new Error('');
    });
    const mysql = await blank.findOrCreate({
      service: 'mysql',
      version: '9.7',
      projectId: modules.project,
    });
    await errorOf(blank.ensureRunning(mysql.id));
    expect((await blank.find(mysql.id)).failure).toBe('The start failed and gave no reason');
  });

  // High tier (the wiped-volume path). Bug caught: the hooks not run on the start after a wipe, so
  // the project's user does not come back on the fresh server and the agent cannot log in. The
  // fake daemon cannot hold a server, so the hook provisions the suite's real Postgres, and the
  // wipe's loss of the role is done by hand.
  test('a wiped instance comes back with the hook-provisioned user', async () => {
    const { postgres } = await import('../modules/services/definitions/postgres');
    const config = serverConfig();
    const admin: AdminTarget = { ...config, version: '16' };
    const grant = {
      user: scratchName(),
      password: generatePassword(),
      databases: [],
      reserved: [],
    };
    const instances = make();
    instances.onStarted(async () => {
      await postgres.provision(admin, grant);
    });
    const login = async (): Promise<boolean> => {
      const sql = new SQL({
        adapter: 'postgres',
        hostname: config.host,
        port: config.port,
        username: grant.user,
        password: grant.password,
        database: 'postgres',
        max: 1,
        connectionTimeout: 5,
      });
      try {
        await sql`SELECT 1`;
        return true;
      } catch {
        return false;
      } finally {
        await sql.close();
      }
    };
    const instance = await instances.findOrCreate(postgres18());
    await instances.ensureRunning(instance.id);
    expect(await login()).toBe(true);
    await instances.wipe(instance.id).done;
    await withAdmin(async (client) => {
      await client.query(`DROP ROLE "${grant.user}"`);
    });
    expect(await login()).toBe(false);
    expect((await instances.ensureRunning(instance.id)).state).toBe('running');
    expect(await login()).toBe(true);
  });

  // High tier. Bug caught: a container that restarted without the hub (a daemon restart, its
  // restart policy) taken as still set up, so Dragonfly's in-memory project user stays gone and
  // the agent gets auth errors; or the hooks run again on every call though nothing restarted.
  test('a container restarted behind the hub runs its hooks again, through the door and reconcile', async () => {
    let ran = 0;
    const hook: StartHook = async () => {
      ran += 1;
    };
    const instances = make();
    instances.onStarted(hook);
    const instance = await instances.findOrCreate(postgres18());
    await instances.ensureRunning(instance.id);
    await instances.ensureRunning(instance.id);
    expect(ran).toBe(1);
    onlyContainer().startedAt = daemonTime(new Date(Date.now() + 5000));
    expect((await instances.ensureRunning(instance.id)).state).toBe('running');
    await instances.ensureRunning(instance.id);
    expect(ran).toBe(2);
    instances.close();
    onlyContainer().startedAt = daemonTime(new Date(Date.now() + 10_000));
    const after = make();
    after.onStarted(hook);
    await after.reconcile();
    const view = await eventually(
      async () => after.find(instance.id),
      (found) => ran === 3 && found.state === 'running',
    );
    expect([ran, view.state, starts()]).toEqual([3, 'running', 1]);
  });
});

describe('stops, leases, the idle timer, wipe and reconcile', () => {
  // High tier (state machine, liveness). Bug caught: a stop of an instance whose container never
  // existed (a failed pull) stuck in stopping on the daemon's 404, after which every Stop and Wipe
  // fails; a stop that died part-way never retried; a wipe of a stopped instance not recording
  // `wipedAt` (the Settings row would tell the owner its data stays).
  test('a stop with no container, and one left stopping, both end stopped', async () => {
    const instances = make();
    fake.behaviour.pullError = 'manifest unknown';
    fake.images.clear();
    const instance = await instances.findOrCreate(postgres18());
    await errorOf(instances.ensureRunning(instance.id));
    expect(fake.containers.size).toBe(0);
    expect((await instances.stop(instance.id).done).state).toBe('stopped');
    await modules.model.update(
      { state: 'stopping', failure: null },
      { where: { id: instance.id } },
    );
    expect((await instances.stop(instance.id).done).state).toBe('stopped');
    // a wipe of a stopped instance (it never ran) still records that its data was wiped
    const wiped = await instances.wipe(instance.id).done;
    expect([wiped.state, wiped.wipedAt !== null]).toEqual(['stopped', true]);
  });

  // High tier (lease expiry and the idle timer). Bug caught: an instance stopped under a live lease,
  // a lease that lives longer or shorter than its 90 s from the last heartbeat, an idle timer that
  // never starts after the last lease ends or counts from another moment than that end, or one that
  // a new lease does not cancel.
  test('the idle timer stops an instance only once no lease holds it', async () => {
    const clock = fakeClock();
    const instances = make({ clock });
    const instance = await instances.findOrCreate(postgres18());
    await instances.ensureRunning(instance.id);
    expect((await instances.find(instance.id)).idleStopAt).toBe(
      new Date(30 * 60_000).toISOString(),
    );
    const lease = instances.acquireLease(instance.id, 'session-a');
    expect((await instances.find(instance.id)).idleStopAt).toBeNull();
    clock.advance(60_000);
    expect(lease.heartbeat()).toBe(true);
    // the heartbeats stop: the lease lives 90 s from the last one, to the millisecond
    clock.advance(89_999);
    expect((await instances.find(instance.id)).leases).toBe(1);
    clock.advance(1);
    expect(lease.heartbeat()).toBe(false);
    const idle = await eventually(
      async () => instances.find(instance.id),
      (view) => view.idleStopAt !== null,
    );
    expect([idle.leases, idle.state, idle.idleStopAt]).toEqual([
      0,
      'running',
      new Date(150_000 + 30 * 60_000).toISOString(),
    ]);
    clock.advance(30 * 60_000 - 1);
    expect((await instances.find(instance.id)).state).toBe('running');
    clock.advance(1);
    const stopped = await eventually(
      async () => instances.find(instance.id),
      (view) => view.state === 'stopped',
    );
    expect(stopped.state).toBe('stopped');
    expect(onlyContainer().status).toBe('exited');
  });

  // High tier (a removal is all or nothing). Bug caught: an instance removed while a lease holds it
  // (its data deleted under a running session), or one whose daemon refused the removal losing its
  // row anyway (a container and volume nothing tracks, and its port handed out again).
  test('remove is refused under a lease, and keeps the row when the daemon refuses', async () => {
    const instances = make();
    const instance = await instances.findOrCreate(postgres18());
    await instances.ensureRunning(instance.id);
    const lease = instances.acquireLease(instance.id, 'session-a');
    const held = await errorOf(instances.remove(instance.id, async () => Promise.resolve()));
    lease.release();
    fake.behaviour.fail = { path: /^\/volumes\//, status: 500, message: 'volume is in use' };
    const refused = await errorOf(instances.remove(instance.id, async () => Promise.resolve()));
    fake.behaviour.fail = null;
    expect([
      (held as Error).message,
      refused instanceof Error,
      await modules.model.count({ where: { id: instance.id } }),
    ]).toEqual([
      'A running session holds this instance; remove it once the session has ended',
      true,
      1,
    ]);
    await instances.remove(instance.id, async () => Promise.resolve());
    expect(await modules.model.count({ where: { id: instance.id } })).toBe(0);
  });

  // High tier (a lease held through a long wait). Bug caught: a launch's lease beaten only once its
  // start returns, so a start longer than the lease's 90 s (an image pull) lets it expire and the
  // idle timer stop the database under the agent; and a lease found expired at a beat left expired
  // for the rest of the run instead of taken again.
  test('held leases outlive a long wait, and one found expired is taken again', async () => {
    const clock = fakeClock();
    const instances = make({ clock });
    const instance = await instances.findOrCreate(postgres18());
    await instances.ensureRunning(instance.id);
    const held = instances.holdLeases([instance.id], 'project:1:session:a');
    clock.advance(200_000);
    expect([
      instances.leaseHolders(instance.id),
      (await instances.find(instance.id)).idleStopAt,
    ]).toEqual([['project:1:session:a'], null]);
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      // the expiry runs before the beat that was due first
      clock.advance(200_000, { lateFirst: true });
      await instances.find(instance.id);
      expect([
        instances.leaseHolders(instance.id),
        (await instances.find(instance.id)).idleStopAt,
        warned.mock.calls.length > 0,
      ]).toEqual([['project:1:session:a'], null, true]);
    } finally {
      warned.mockRestore();
    }
    held.release();
    expect(instances.leaseHolders(instance.id)).toEqual([]);
  });

  // High tier (the idle timer against a start). Bug caught: an idle timer that ran out while a start
  // held the instance's lock stopping, once the lock was free, the instance that start had just
  // brought up and armed a fresh timer for (the owner pressing Start as the idle timeout expired).
  test('an idle stop that waited behind a start leaves the started instance running', async () => {
    const clock = fakeClock();
    const instances = make({ clock });
    const instance = await instances.findOrCreate(postgres18());
    await instances.ensureRunning(instance.id);
    // the daemon lost the container, so the next start makes a new one, and its image check is slow
    fake.containers.clear();
    fake.calls.length = 0;
    fake.behaviour.delay = { path: /^\/images\//, ms: 50 };
    const started = instances.ensureRunning(instance.id);
    await eventually(
      async () => fake.calls.some((call) => call.startsWith('GET /images/')),
      (seen) => seen,
    );
    // the first start's timer runs out while this start holds the lock
    clock.advance(30 * 60_000);
    await started;
    // queued behind the idle stop, so it runs once that stop has had its turn
    await instances.start(instance.id).done;
    const view = await instances.find(instance.id);
    expect([
      view.state,
      view.idleStopAt,
      fake.calls.filter((call) => call.endsWith('/stop')).length,
    ]).toEqual(['running', new Date(60 * 60_000).toISOString(), 0]);
  });

  // High tier. Bug caught: the idle timer armed on a failed instance when a lease ends, whose stop
  // half an hour later erases the failed start's log lines; a Stop of a failed instance clearing
  // them before its container has stopped.
  test('a failed instance gets no idle timer, and keeps its failure until it has stopped', async () => {
    const clock = fakeClock();
    const instances = make({ clock });
    fake.behaviour.health = 'unhealthy';
    const instance = await instances.findOrCreate(postgres18());
    await errorOf(instances.ensureRunning(instance.id));
    instances.acquireLease(instance.id, 'session-a').release();
    // the lease's end reads the row before it would arm a timer; give that read its moment
    await Bun.sleep(25);
    clock.advance(31 * 60_000);
    await Bun.sleep(25);
    const kept = await instances.find(instance.id);
    expect([kept.state, kept.idleStopAt, kept.failure]).toEqual([
      'failed',
      null,
      'Its health check failed',
    ]);
    const { begun, done } = instances.stop(instance.id);
    expect([(await begun).state, (await begun).failure]).toEqual([
      'failed',
      'Its health check failed',
    ]);
    expect([(await done).state, (await done).failure]).toEqual(['stopped', null]);
  });

  // High tier. Bug caught: the idle timeout's settings row unreadable (missing) failing a start
  // whose container is already up, instead of the timer falling back to the default.
  test('an unreadable idle timeout leaves the start up, timed by the default', async () => {
    const clock = fakeClock();
    const instances = make({ clock });
    const { default: ServicesSettings } = await import('../database/models/ServicesSettings');
    const error = spyOn(console, 'error').mockImplementation(() => undefined);
    await ServicesSettings.destroy({ where: { id: 1 } });
    try {
      const instance = await instances.findOrCreate(postgres18());
      const view = await instances.ensureRunning(instance.id);
      expect([view.state, view.idleStopAt]).toEqual([
        'running',
        new Date(30 * 60_000).toISOString(),
      ]);
      expect(String(error.mock.calls[0]?.[1])).toContain(
        'INSERT INTO "servicesSettings" (id) VALUES (1)',
      );
    } finally {
      error.mockRestore();
      await ServicesSettings.create({ id: 1, idleMinutes: 30, updatedAt: new Date() });
    }
  });

  // High tier (data loss). Bug caught: a wipe under a running session's lease, or one that refuses
  // but has already removed something; a wipe that keeps the volume, so the next start finds the
  // old data; a wipe of a running instance that leaves it, because the removal was sent without
  // force and the daemon refuses to remove a running container; the row (its view and its push are
  // one) not saying the data was wiped (the Settings row would tell the owner the data stays), on a running instance or
  // a stopped one, or still saying so once a start has put a fresh volume in use.
  test('a wipe is refused under a lease, and removes the container and its volume', async () => {
    const instances = make();
    const instance = await instances.findOrCreate(volumeBacked());
    await instances.ensureRunning(instance.id);
    const lease = instances.acquireLease(instance.id, 'session-a');
    expect(((await errorOf(instances.wipe(instance.id).done)) as Error).message).toBe(
      'A running session holds this instance; wipe it once the session has ended',
    );
    expect([onlyContainer().status, fake.volumes.size]).toEqual(['running', 1]);
    lease.release();
    const wiped = await instances.wipe(instance.id).done;
    expect([
      wiped.state,
      wiped.wipedAt !== null,
      (await instances.find(instance.id)).wipedAt,
    ]).toEqual(['stopped', true, wiped.wipedAt]);
    expect([fake.containers.size, fake.volumes.size]).toEqual([0, 0]);
    // a second wipe, of a stopped instance, is safe and is the latest
    const again = await instances.wipe(instance.id).done;
    expect([again.state, (again.wipedAt ?? '') >= (wiped.wipedAt ?? '')]).toEqual([
      'stopped',
      true,
    ]);
    // the next start makes a fresh container and volume, and the data is in use again
    const started = await instances.ensureRunning(instance.id);
    expect([started.state, started.wipedAt, (await instances.find(instance.id)).wipedAt]).toEqual([
      'running',
      null,
      null,
    ]);
    expect([fake.containers.size, fake.volumes.size]).toEqual([1, 1]);
  });

  // High tier. Bug caught: a hub restart that leaves rows saying running for containers that are
  // gone, misses a container still running (no idle timer, so it never stops), leaves a container
  // that is up but not healthy yet unmanaged instead of waiting for it, or, with the daemon down,
  // keeps rows reading running, or stores (and so answers clients) a failure naming the socket's
  // file path; a retired shared instance (a row with no project, migration 96) left running with
  // its data volume, or its row kept once both are gone.
  test('reconcile adopts running containers, waits for unhealthy ones, marks lost ones stopped, retires shared ones, and fails all when the daemon is down', async () => {
    await modules.settings.updateServiceSettings(
      'mysql',
      { allowedVersions: ['9.7', '8.4'] },
      { callerId: owner },
    );
    const before = make();
    const kept = await before.findOrCreate(postgres18());
    const gone = await before.findOrCreate({
      service: 'mysql',
      version: '9.7',
      projectId: modules.project,
    });
    const shared = await before.findOrCreate({
      service: 'mysql',
      version: '8.4',
      projectId: modules.project,
    });
    const late = await before.findOrCreate({
      service: 'dragonfly',
      version: '1.38.0',
      projectId: modules.project,
    });
    await before.ensureRunning(kept.id);
    await before.ensureRunning(gone.id);
    await before.ensureRunning(late.id);
    await before.ensureRunning(shared.id);
    before.close();
    const named = async (id: number): Promise<string> => {
      const row = await modules.model.findByPk(id);
      return row === null ? '' : containerName(row);
    };
    const [goneName, sharedName] = [await named(gone.id), await named(shared.id)];
    fake.containers.delete(goneName);
    // what migration 96 leaves of a shared instance: a row with no project
    await modules.model.update({ projectId: null }, { where: { id: shared.id } });
    const lateContainer = [...fake.containers.values()].find((c) =>
      c.name.startsWith('hub-svc-dragonfly-'),
    );
    if (lateContainer !== undefined) lateContainer.health = 'starting';
    const after = make();
    const retired = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await after.reconcile();
    } finally {
      retired.mockRestore();
    }
    const [k, g] = await Promise.all([after.find(kept.id), after.find(gone.id)]);
    expect([
      k.state,
      k.idleStopAt === null,
      g.state,
      await modules.model.count({ where: { id: shared.id } }),
      fake.containers.has(sharedName),
      fake.volumes.has(`${sharedName}-data`),
    ]).toEqual(['running', false, 'stopped', 0, false, false]);
    await modules.settings.updateServiceSettings(
      'mysql',
      { allowedVersions: null },
      { callerId: owner },
    );
    // the one door takes it over, and waits on its health check
    const waiting = await eventually(
      async () => after.find(late.id),
      (view) => view.state === 'starting',
    );
    expect(waiting.state).toBe('starting');
    if (lateContainer !== undefined) lateContainer.health = 'healthy';
    const back = await eventually(
      async () => after.find(late.id),
      (view) => view.state === 'running',
    );
    expect(back.state).toBe('running');
    const down = make({ socket: '/nowhere/docker.sock' });
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await down.reconcile();
    } finally {
      logged.mockRestore();
    }
    const failed = await down.find(kept.id);
    expect([failed.state, failed.failure]).toEqual([
      'failed',
      'The services daemon did not answer GET /_ping (ENOENT)',
    ]);
  });

  // High tier (reconcile's liveness). Bug caught: one row whose inspect the daemon refuses ending
  // reconcile, so the rows after it are never judged and a running one gets no idle timer.
  test('reconcile judges every row when one row fails', async () => {
    const before = make();
    const first = await before.findOrCreate(postgres18());
    const second = await before.findOrCreate({
      service: 'mysql',
      version: '9.7',
      projectId: modules.project,
    });
    await before.ensureRunning(first.id);
    await before.ensureRunning(second.id);
    before.close();
    const firstName = [...fake.containers.keys()].find((name) =>
      name.startsWith('hub-svc-postgres-'),
    );
    fake.behaviour.fail = {
      path: new RegExp(`^/containers/${firstName ?? ''}/json$`),
      status: 500,
      message: 'inspect broke',
    };
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const after = make();
      await after.reconcile();
      const view = await after.find(second.id);
      expect([view.state, view.idleStopAt === null, String(logged.mock.calls[0]?.[0])]).toEqual([
        'running',
        false,
        `Services: reconciling instance ${first.id} failed; it is left as it was`,
      ]);
    } finally {
      logged.mockRestore();
    }
  });

  // High tier. Bug caught: the module closing (the hub shutting down) while reconcile waits for
  // the daemon taken as a daemon that never answered, so every instance that was up is written
  // failed on the way down.
  test('a close while reconcile waits for the daemon writes nothing', async () => {
    const instance = await make().findOrCreate(postgres18());
    await modules.model.update({ state: 'running' }, { where: { id: instance.id } });
    const instances = make({ socket: '/nowhere/docker.sock', reconcileRetryMs: [60_000] });
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const reconciled = instances.reconcile();
      instances.close();
      await reconciled;
    } finally {
      logged.mockRestore();
    }
    const view = await instances.find(instance.id);
    expect([view.state, view.failure]).toEqual(['running', null]);
  });

  // High tier. Bug caught: a daemon a moment slower to start than the hub (both start together)
  // taken as down at once, every running instance marked failed and its container left unmanaged.
  test('reconcile waits for a daemon that answers late', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'late-daemon-'));
    const socket = join(dir, 'docker.sock');
    const instance = await make().findOrCreate(postgres18());
    await modules.model.update({ state: 'running' }, { where: { id: instance.id } });
    const instances = make({ socket, reconcileRetryMs: [20, 20, 20, 20, 20] });
    const reconciled = instances.reconcile();
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    await Bun.sleep(10);
    const lateDaemon = await startFakeDaemon(socket);
    try {
      await reconciled;
      const view = await instances.find(instance.id);
      expect([view.state, view.failure]).toEqual(['stopped', null]);
    } finally {
      warn.mockRestore();
      await lateDaemon.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
