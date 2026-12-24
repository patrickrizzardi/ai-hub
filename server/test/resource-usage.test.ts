import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import ServiceInstance from '../database/models/ServiceInstance';
import { loadRunningInstances, loadSessionMeta } from '../modules/resourceUsage/attribution';
import { saveRows } from '../modules/resourceUsage/history';
import { resourceWatchersOf } from '../modules/resourceUsage/resourcePush';
import type { HistoryRow } from '../modules/resourceUsage/minuteAggregator';
import { clearLatestSample, createSampler } from '../modules/resourceUsage/sampler';
import { containerName } from '../modules/services/containers';
import { createDaemon } from '../modules/services/daemon';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startFakeProc } from './fakeProc';
import type { FakeProc } from './fakeProc';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { sql } from './usageWorld';

/*
 * The Machine tab's endpoints (transport/http/resourceUsage.ts) through the real HTTP layer and a
 * real database, with the real sampler cycle reading a stand-in /proc (fakeProc.ts) and the real
 * daemon client against the fake Engine API (fakeDaemon.ts); the clock is the test's own, so a
 * minute passes with no wait. High tier: whose processes and containers an answer shows (another
 * user's never), and the history the owner judges a short machine by: a minute averaged and stored
 * once, kept 7 days, a gap told from a quiet minute.
 */

let h: Harness;
let fake: FakeDaemon;
let proc: FakeProc;
let owner: number;
let stranger: number;
let project: number;
let strangerProject: number;
let instance: ServiceInstance;

const OWNER_SESSION = '00000000-0000-4000-8000-0000000000a1';
const NO_PROJECT_SESSION = '00000000-0000-4000-8000-0000000000a2';
const STRANGER_SESSION = '00000000-0000-4000-8000-0000000000b1';

const clock = { wallMs: Date.parse('2026-11-30T12:00:00Z'), monoMs: 5_000_000 };
const tick = (seconds: number): void => {
  clock.wallMs += seconds * 1000;
  clock.monoMs += seconds * 1000;
};

beforeAll(async () => {
  fake = await startFakeDaemon();
  proc = await startFakeProc();
  h = await startHarness();
  owner = await h.newUser();
  stranger = await h.newUser();
  const ownerAccount = await h.newAccount(owner);
  const strangerAccount = await h.newAccount(stranger);
  project = await h.newProject(owner, 'Thrively');
  strangerProject = await h.newProject(stranger, 'Secret');
  const agent = await h.newAgent(owner, { name: 'builder' });
  const session = (
    id: string,
    account: number,
    user: number,
    projectId: number | null,
    agentId: number | null,
    title: string,
  ) =>
    sql(
      `INSERT INTO "sessions" ("id", "accountId", "userId", "agentId", "projectId", "title", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, now(), now())`,
      [id, account, user, agentId, projectId, title],
    );
  await session(OWNER_SESSION, ownerAccount, owner, project, agent, 'Cart fix');
  await session(NO_PROJECT_SESSION, ownerAccount, owner, null, null, 'Scratch');
  await session(STRANGER_SESSION, strangerAccount, stranger, strangerProject, null, 'Not yours');
  instance = await ServiceInstance.create({
    service: 'postgres',
    version: '18',
    projectId: project,
    port: 20000,
  });
  await sql(`UPDATE "serviceInstances" SET "state" = 'running' WHERE "id" = $1`, [instance.id]);
  await instance.reload();
  fake.containers.set(containerName(instance), {
    id: 'c1',
    name: containerName(instance),
    image: 'postgres:18',
    env: [],
    labels: {},
    status: 'running',
    health: 'healthy',
    volume: null,
    startedAt: '0001-01-01T00:00:00Z',
    created: {},
    stats: null,
  });
});

afterAll(async () => {
  clearLatestSample();
  await h.stop();
  await fake.stop();
  await proc.stop();
});

const setContainer = (nanos: number, usage: number, cache: number): void => {
  const found = fake.containers.get(containerName(instance));
  if (found === undefined) throw new Error('the fake container is missing');
  found.stats = {
    cpu_stats: { cpu_usage: { total_usage: nanos } },
    memory_stats: { usage, limit: 4_000_000_000, stats: { inactive_file: cache } },
    pids_stats: { current: 7 },
  };
};

// a tree of three processes for the owner's session, one for the no-project session and one for the
// stranger's, at a CPU counter that grows by `ticks` each call
let counter = 0;
const setProcesses = async (ticks: number): Promise<void> => {
  counter += ticks;
  await proc.set({ pid: 10, parentPid: 1, name: 'bwrap', utime: counter, rssPages: 250 });
  await proc.set({ pid: 11, parentPid: 10, name: 'claude', utime: counter, rssPages: 250 });
  await proc.set({
    pid: 12,
    parentPid: 11,
    name: 'bash',
    utime: counter,
    rssPages: 500,
    cmdline: ['bun', 'run', 'test'],
  });
  await proc.set({ pid: 20, parentPid: 1, name: 'claude', rssPages: 100 });
  await proc.set({ pid: 30, parentPid: 1, name: 'claude', rssPages: 9999 });
  await proc.setMachine({
    cpu: [counter * 4, 0, 0, 100_000 + counter * 16, 0, 0, 0, 0],
    cores: 4,
    memTotalKib: 8_000_000,
    memAvailableKib: 6_000_000,
  });
};

const makeSampler = () =>
  createSampler({
    procRoot: proc.root,
    runPids: () => [
      [10, OWNER_SESSION],
      [20, NO_PROJECT_SESSION],
      [30, STRANGER_SESSION],
    ],
    containerStats: (name) => createDaemon(fake.socket).containerStats(name),
    loadSessions: loadSessionMeta,
    loadInstances: loadRunningInstances,
    clock: () => ({ ...clock }),
  });

describe('the live answer', () => {
  // Bug caught: another user's session or container in an answer; a project's total that is not
  // its sessions plus its services; CPU read before there are two readings; container memory
  // counted with its page cache; the no-project sessions lost or merged into a project; the
  // answer before the first reading not being an answer.
  test('shows the caller’s own, grouped by project, with the machine', async () => {
    const before = await h.api(owner, 'GET', '/api/v1/resource-usage');
    expect(before.status).toBe(200);
    expect(before.json).toMatchObject({ sampledAt: null, projects: [], machine: null });

    const sampler = makeSampler();
    await setProcesses(0);
    setContainer(1_000_000_000, 1_500_000, 500_000);
    await sampler.runCycle();
    tick(5);
    await setProcesses(100);
    setContainer(3_500_000_000, 1_500_000, 500_000);
    await sampler.runCycle();

    const live = await h.api(owner, 'GET', '/api/v1/resource-usage');
    expect(live.status).toBe(200);
    expect(live.json.sampledAt).toBe('2026-11-30T12:00:05.000Z');
    expect(live.json.intervalMs).toBe(5000);
    expect(live.json.problems).toEqual([]);
    expect(live.json.machine).toEqual({
      cores: 4,
      cpuFraction: 0.2,
      memoryUsedBytes: 2_000_000 * 1024,
      memoryTotalBytes: 8_000_000 * 1024,
    });
    // heaviest first: the project's sessions and service, then the no-project sessions
    const [thrively, none] = live.json.projects;
    expect(live.json.projects).toHaveLength(2);
    expect(thrively).toMatchObject({ projectId: project, projectName: 'Thrively', pids: 3 + 7 });
    expect(thrively.sessions).toEqual([
      {
        sessionId: OWNER_SESSION,
        title: 'Cart fix',
        agent: { id: expect.any(Number), name: 'builder' },
        processes: 3,
        // 3 processes of 100 ticks over 5 s
        cpuCores: 0.6,
        memoryBytes: 1000 * 4096,
        heaviest: { command: 'bun run test', memoryBytes: 500 * 4096 },
      },
    ]);
    expect(thrively.services).toEqual([
      {
        instanceId: Number(instance.id),
        service: 'postgres',
        version: '18',
        // 2.5 s of CPU over 5 s
        cpuCores: 0.5,
        memoryBytes: 1_000_000,
        memoryLimitBytes: 4_000_000_000,
        pids: 7,
      },
    ]);
    expect(thrively.memoryBytes).toBe(1000 * 4096 + 1_000_000);
    expect(thrively.cpuCores).toBeCloseTo(1.1, 10);
    expect(none).toMatchObject({ projectId: null, projectName: null, pids: 1 });
    expect(none.sessions[0]).toMatchObject({ sessionId: NO_PROJECT_SESSION, agent: null });
    expect(live.json.hub).toMatchObject({ sessions: 2, services: 1, pids: 11 });
    expect(JSON.stringify(live.json)).not.toContain(STRANGER_SESSION);

    const theirs = await h.api(stranger, 'GET', '/api/v1/resource-usage');
    expect(theirs.json.projects.map((entry: { projectId: number }) => entry.projectId)).toEqual([
      strangerProject,
    ]);
    expect(theirs.json.projects[0].services).toEqual([]);
  });
});

const range = (projectId: number | string, from: string, to: string): string =>
  `/api/v1/resource-usage/history?projectId=${projectId}&from=${from}&to=${to}`;

describe('the history', () => {
  // Bug caught: a minute never written, written twice for one minute (a restart inside it) as two
  // rows or as the last half only, rows older than 7 days kept, another user's project (or the
  // no-project sessions) readable, a quiet minute drawn as a gap or a gap as a quiet minute, and a
  // bad range answered with data.
  test('a closed minute is stored once, pruned at 7 days, and read by project', async () => {
    await sql(
      `INSERT INTO "resourceSamples" ("minute", "scope", "subjectId", "samples")
       VALUES ('2026-11-22T11:59:00Z', 'machine', '', 1), ('2026-11-23T12:05:00Z', 'machine', '', 1)`,
      [],
    );
    const sampler = makeSampler();
    await setProcesses(0);
    // two readings in the minute of 12:01 (the first test's sampler read 12:00:00 and 12:00:05)
    tick(55);
    await sampler.runCycle();
    tick(5);
    await setProcesses(100);
    await sampler.runCycle();
    // nothing is written until a reading of the next minute closes this one
    expect(await sql(`SELECT 1 FROM "resourceSamples" WHERE "scope" = 'session'`, [])).toEqual([]);
    tick(55);
    await sampler.runCycle();
    const stored = await sql(
      `SELECT "scope", "samples" FROM "resourceSamples" WHERE "minute" = '2026-11-30T12:01:00Z' ORDER BY 1, 2`,
      [],
    );
    expect(stored.map((row) => row['scope'])).toEqual([
      'machine',
      'service',
      'session',
      'session',
      'session',
    ]);
    expect(stored.every((row) => row['samples'] === 2)).toBe(true);
    // the row of 8 days ago is pruned, the one of 7 days minus a few minutes kept
    const old = await sql(
      `SELECT "minute" FROM "resourceSamples" WHERE "minute" < '2026-11-24T00:00:00Z'`,
      [],
    );
    expect(old.map((row) => (row['minute'] as Date).toISOString())).toEqual([
      '2026-11-23T12:05:00.000Z',
    ]);

    const day = await h.api(
      owner,
      'GET',
      range(project, '2026-11-30T12:00:00Z', '2026-11-30T12:04:00Z'),
    );
    expect(day.status).toBe(200);
    expect(day.json.stepMs).toBe(60_000);
    expect(day.json.times).toEqual(
      [0, 1, 2, 3].map((minute) => Date.parse('2026-11-30T12:00:00Z') + minute * 60_000),
    );
    // only the minute the hub took readings in has figures: the rest are gaps, not zeros
    expect(day.json.machine.cores).toBe(4);
    expect(day.json.machine.memoryTotalBytes).toBe(8_000_000 * 1024);
    expect(day.json.machine.memoryUsedBytes).toEqual([null, 2_000_000 * 1024, null, null]);
    const sessionSeries = day.json.series.find(
      (series: { kind: string }) => series.kind === 'session',
    );
    expect(sessionSeries).toMatchObject({
      id: OWNER_SESSION,
      title: 'Cart fix',
      agentName: 'builder',
      service: null,
    });
    expect(sessionSeries.memoryBytes).toEqual([null, 1000 * 4096, null, null]);
    expect(sessionSeries.memoryPeakBytes).toEqual([null, 1000 * 4096, null, null]);
    // 0 cores at the sampler's first reading and 0.6 at its second
    expect(sessionSeries.cpuCores[1]).toBeCloseTo(0.3, 10);
    const serviceSeries = day.json.series.find(
      (series: { kind: string }) => series.kind === 'service',
    );
    expect(serviceSeries).toMatchObject({
      id: String(instance.id),
      service: 'postgres',
      version: '18',
      title: null,
    });
    // the owner's no-project sessions are the other "project", never the stranger's
    expect(
      day.json.otherProjects.map((other: { projectId: number | null }) => other.projectId),
    ).toEqual([null]);

    const none = await h.api(
      owner,
      'GET',
      range('none', '2026-11-30T12:00:00Z', '2026-11-30T12:04:00Z'),
    );
    expect(none.json.series.map((series: { id: string }) => series.id)).toEqual([
      NO_PROJECT_SESSION,
    ]);
    expect(none.json.otherProjects.map((other: { projectId: number }) => other.projectId)).toEqual([
      project,
    ]);

    // a week is read in buckets of five minutes
    const week = await h.api(
      owner,
      'GET',
      range(project, '2026-11-24T00:00:00Z', '2026-11-30T23:59:00Z'),
    );
    expect(week.status).toBe(200);
    expect(week.json.stepMs).toBe(300_000);
    expect(week.json.times[1] - week.json.times[0]).toBe(300_000);
  });

  // Bug caught: another user's project readable by its id (the id says whether it exists), a range
  // the server cannot bound, a project id that is not a number reaching the query.
  test('refuses another user’s project and a bad query', async () => {
    const from = '2026-11-30T12:00:00Z';
    const to = '2026-11-30T13:00:00Z';
    expect((await h.api(owner, 'GET', range(strangerProject, from, to))).status).toBe(404);
    expect((await h.api(owner, 'GET', range(999_999_999, from, to))).status).toBe(404);
    expect((await h.api(owner, 'GET', range('x', from, to))).status).toBe(400);
    expect((await h.api(owner, 'GET', range(project, to, from))).status).toBe(400);
    expect(
      (await h.api(owner, 'GET', range(project, '2026-11-01T00:00:00Z', '2026-11-30T00:00:00Z')))
        .status,
    ).toBe(400);
    expect((await h.api(owner, 'GET', range(project, 'nope', to))).status).toBe(400);
    expect((await h.api(owner, 'GET', '/api/v1/resource-usage/history')).status).toBe(400);
  });
});

const row = (fields: Partial<HistoryRow>): HistoryRow => ({
  minute: new Date('2026-11-30T14:00:00Z'),
  scope: 'session',
  subjectId: 'merge-me',
  userId: null,
  projectId: null,
  title: null,
  agentName: null,
  service: null,
  version: null,
  cpuCores: 1,
  memoryBytes: 100,
  memoryPeakBytes: 100,
  capacityCores: null,
  capacityMemoryBytes: null,
  samples: 1,
  ...fields,
});

describe('a container’s memory', () => {
  // Bug caught: the raw Engine API usage (it includes the page cache: 2.39 GB shown for a 425 MB
  // container) reported as the container's memory, on either cgroup version, or a negative figure
  // when the cache is the larger.
  const shapes: Array<[string, Record<string, number>, number]> = [
    ['cgroup v2: inactive_file', { inactive_file: 600, file: 900 }, 400],
    ['cgroup v1: total_inactive_file', { total_inactive_file: 300, cache: 800 }, 700],
    ['old v1: cache only', { cache: 250 }, 750],
    ['no cache figure', {}, 1000],
    ['cache larger than usage', { inactive_file: 5000 }, 0],
  ];
  for (const [shape, stats, expected] of shapes) {
    test(`excludes the page cache, ${shape}`, async () => {
      const found = fake.containers.get(containerName(instance));
      if (found === undefined) throw new Error('the fake container is missing');
      found.stats = {
        cpu_stats: { cpu_usage: { total_usage: 1 } },
        memory_stats: { usage: 1000, limit: 4000, stats },
        pids_stats: { current: 1 },
      };
      const read = await createDaemon(fake.socket).containerStats(containerName(instance));
      expect(read?.memoryBytes).toBe(expected);
    });
  }
});

describe('writing a minute whose project was deleted', () => {
  // Bug caught: one project or user deleted between a reading and the minute's write failing the
  // foreign key for the whole batch, so every other project and the machine row lost the minute.
  test('saves the other rows and skips only those of the deleted project or user', async () => {
    const doomedUser = await h.newUser();
    const doomedProject = await h.newProject(doomedUser, 'Doomed');
    await sql(`DELETE FROM "projects" WHERE "id" = $1`, [doomedProject]);
    await sql(`DELETE FROM "users" WHERE "id" = $1`, [doomedUser]);
    const minute = new Date('2026-11-30T15:00:00Z');
    await saveRows([
      row({
        minute,
        scope: 'machine',
        subjectId: '',
        cpuCores: 1,
        capacityCores: 4,
        capacityMemoryBytes: 8,
      }),
      row({ minute, subjectId: 'kept', userId: owner, projectId: project }),
      row({ minute, subjectId: 'kept-no-project', userId: owner, projectId: null }),
      row({ minute, subjectId: 'gone-project', userId: owner, projectId: doomedProject }),
      row({ minute, subjectId: 'gone-user', userId: doomedUser, projectId: null }),
      row({
        minute,
        scope: 'service',
        subjectId: 'gone-service',
        userId: owner,
        projectId: doomedProject,
      }),
    ]);
    const stored = await sql(
      `SELECT "subjectId" FROM "resourceSamples" WHERE "minute" = $1 ORDER BY 1`,
      [minute],
    );
    expect(stored.map((found) => found['subjectId'])).toEqual(['', 'kept', 'kept-no-project']);
  });
});

describe('writing a minute twice', () => {
  // Bug caught: a restart inside a minute overwriting the first part with the second (the hour
  // before the restart averaged away), or adding a second row for the minute.
  test('merges into one row: averaged over both, the higher peak, the readings added', async () => {
    const own = { userId: owner, projectId: project };
    await saveRows([
      row({ ...own, cpuCores: 2, memoryBytes: 100, memoryPeakBytes: 150, samples: 3 }),
    ]);
    await saveRows([
      row({ ...own, cpuCores: 6, memoryBytes: 300, memoryPeakBytes: 200, samples: 1 }),
    ]);
    const merged = await sql(`SELECT * FROM "resourceSamples" WHERE "subjectId" = 'merge-me'`, []);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      cpuCores: 3,
      memoryBytes: 150,
      memoryPeakBytes: 200,
      samples: 4,
    });
  });
});

describe('the live answer on the websocket', () => {
  // Medium tier. Bug caught: the usage pushed to a connection that never sent resourceWatch, to
  // another user's (it would carry their sessions), after a resourceUnwatch or a close, a push
  // that carries a different answer than GET /resource-usage, or a history `minuteClosed` sent
  // before the minute's rows were written (the client's re-read would miss them).
  test('Medium: usage pushed to a connection that never watched, to another user, or after unwatch or close', async () => {
    const watcher = h.connect(owner);
    const unwatcher = h.connect(owner);
    const closer = h.connect(owner);
    const bystander = h.connect(owner);
    const strangerWatcher = h.connect(stranger);
    const sockets = [watcher, unwatcher, closer, bystander, strangerWatcher];
    await Promise.all(sockets.map(async (socket) => socket.opened));
    const watching = [watcher, unwatcher, closer, strangerWatcher];
    for (const socket of watching) {
      socket.send({ type: 'resourceWatch' });
      await socket.next((message) => message.type === 'resourceWatching');
    }
    watcher.send({ type: 'resourceWatch' });
    const isUsage = (message: { kind?: string }): boolean => message.kind === 'resourceUsage';
    const usageOf = (socket: (typeof sockets)[number]) => socket.received.filter(isUsage);

    const sampler = makeSampler();
    await setProcesses(0);
    tick(60);
    await sampler.runCycle();
    const first = await watcher.next(isUsage);
    const live = await h.api(owner, 'GET', '/api/v1/resource-usage');
    expect(first).toEqual({
      type: 'rowUpdated',
      kind: 'resourceUsage',
      row: live.json,
      minuteClosed: false,
    });
    const theirs = await strangerWatcher.next(isUsage);
    expect(JSON.stringify(theirs)).toContain(STRANGER_SESSION);
    expect(JSON.stringify(theirs)).not.toContain(OWNER_SESSION);
    await unwatcher.next(isUsage);

    unwatcher.send({ type: 'resourceUnwatch' });
    unwatcher.send({ type: 'ping' });
    await unwatcher.next((message) => message.type === 'pong');
    await closer.close();
    for (let tries = 0; tries < 100 && resourceWatchersOf(owner) > 1; tries += 1) {
      await Bun.sleep(20);
    }
    expect(resourceWatchersOf(owner)).toBe(1);

    tick(60);
    await sampler.runCycle();
    const second = await watcher.next((message) => isUsage(message) && message.minuteClosed);
    const closedMinute = new Date(clock.wallMs - 60_000);
    closedMinute.setUTCSeconds(0, 0);
    expect(
      await sql(`SELECT 1 FROM "resourceSamples" WHERE "minute" = $1 AND "scope" = 'machine'`, [
        closedMinute.toISOString(),
      ]),
    ).toHaveLength(1);
    expect(second.row.sampledAt).toBe(new Date(clock.wallMs).toISOString());
    await strangerWatcher.next((message) => isUsage(message) && message.minuteClosed);

    expect(usageOf(watcher)).toHaveLength(2);
    expect(usageOf(unwatcher)).toHaveLength(1);
    expect(usageOf(bystander)).toHaveLength(0);
    expect(usageOf(strangerWatcher)).toHaveLength(2);
    await Promise.all(sockets.map(async (socket) => socket.close()));
  });

  test('Medium: minuteClosed sent before the minute’s history rows are committed', async () => {
    const watcher = h.connect(owner);
    await watcher.opened;
    watcher.send({ type: 'resourceWatch' });
    await watcher.next((message) => message.type === 'resourceWatching');
    const isUsage = (message: { kind?: string }): boolean => message.kind === 'resourceUsage';
    const sampler = makeSampler();
    await setProcesses(0);
    tick(60);
    await sampler.runCycle();
    await watcher.next(isUsage);

    const { sequelize } = await import('../database/models');
    let releaseLock = (): void => undefined;
    const lockHeld = new Promise<void>((resolve) => {
      sequelize
        .transaction(async (transaction) => {
          await sequelize.query('LOCK TABLE "resourceSamples" IN ACCESS EXCLUSIVE MODE', {
            transaction,
          });
          resolve();
          await new Promise<void>((release) => {
            releaseLock = release;
          });
        })
        .catch(() => undefined);
    });
    await lockHeld;
    tick(60);
    const lockedCycle = sampler.runCycle();
    await Bun.sleep(500);
    const sentWhileWriteBlocked = watcher.received.filter(isUsage).length;
    releaseLock();
    await lockedCycle;
    const closing = await watcher.next((message) => isUsage(message) && message.minuteClosed);

    expect(sentWhileWriteBlocked).toBe(1);
    expect(closing.minuteClosed).toBe(true);
    await watcher.close();
  });
});
