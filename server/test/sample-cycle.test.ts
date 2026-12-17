import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import ServiceInstance from '../database/models/ServiceInstance';
import { loadRunningInstances, loadSessionMeta } from '../modules/resourceUsage/attribution';
import { takeSample } from '../modules/resourceUsage/sampleCycle';
import type { SampleDeps } from '../modules/resourceUsage/sampleCycle';
import { containerName } from '../modules/services/containers';
import { DaemonError } from '../modules/services/daemon';
import type { ContainerStats } from '../modules/services/daemon';
import { startFakeProc } from './fakeProc';
import type { FakeProc } from './fakeProc';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { sql } from './usageWorld';

/*
 * One cycle of the resource sampler (modules/resourceUsage/sampleCycle.ts) over a stand-in /proc
 * folder (fakeProc.ts), a daemon given as a function, and the real attribution queries
 * (modules/resourceUsage/attribution.ts) on a scratch database, with the clock in the test's hand
 * so nothing waits. High tier: the figures the owner decides what to stop by, so a rate that loses a
 * short command's CPU or goes negative, and a failing source that takes the cycle with it, are the
 * bugs these catch.
 */

let h: Harness;
let proc: FakeProc;
let sessionA = '';
let instanceContainer = '';

const SESSION_TITLE = 'Cart fix';

beforeAll(async () => {
  h = await startHarness();
  const owner = await h.newUser();
  const account = await h.newAccount(owner);
  const project = await h.newProject(owner, 'Thrively');
  const agent = await h.newAgent(owner, { name: 'builder' });
  sessionA = crypto.randomUUID();
  await sql(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "agentId", "projectId", "title", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, now(), now())`,
    [sessionA, account, owner, agent, project, SESSION_TITLE],
  );
  const instance = await ServiceInstance.create({
    service: 'postgres',
    version: '18',
    projectId: project,
    port: 20000,
  });
  await sql(`UPDATE "serviceInstances" SET "state" = 'running' WHERE "id" = $1`, [instance.id]);
  await instance.reload();
  instanceContainer = containerName(instance);
});

afterAll(async () => {
  await h.stop();
});

beforeEach(async () => {
  proc = await startFakeProc();
});

afterEach(async () => {
  await proc.stop();
});

interface World {
  deps: SampleDeps;
  now: { wallMs: number; monoMs: number };
  daemon: { stats: Map<string, ContainerStats | Error | null> };
}

const worldOver = (overrides: Partial<SampleDeps> = {}): World => {
  const now = { wallMs: Date.parse('2026-11-30T12:00:00Z'), monoMs: 1_000_000 };
  const daemon: World['daemon'] = { stats: new Map() };
  const deps: SampleDeps = {
    procRoot: proc.root,
    runPids: () => [[10, sessionA]],
    containerStats: async (name) => {
      const stats = daemon.stats.get(name) ?? null;
      if (stats instanceof Error) throw stats;
      return stats;
    },
    loadSessions: loadSessionMeta,
    loadInstances: loadRunningInstances,
    clock: () => ({ ...now }),
    ...overrides,
  };
  return { deps, now, daemon };
};

const advance = (world: World, seconds: number): void => {
  world.now.wallMs += seconds * 1000;
  world.now.monoMs += seconds * 1000;
};

describe('takeSample', () => {
  // Bug caught: a rate that counts a process's whole life instead of the interval, drops the CPU of a
  // short command that ended between two cycles (it reaches the parent as waited-for time), goes
  // negative when a pid is reused, or reads a first cycle as a burst; a machine rate off by the
  // core count; a container's CPU taken from the wrong counter; memory counted with the page cache.
  test('CPU is the change between cycles, short commands included, never negative', async () => {
    const world = worldOver();
    await proc.set({ pid: 10, parentPid: 1, name: 'bwrap', utime: 100, rssPages: 100 });
    await proc.set({ pid: 12, parentPid: 10, name: 'claude', utime: 500, rssPages: 300 });
    await proc.setMachine({
      cpu: [1000, 0, 0, 9000, 0, 0, 0, 0],
      cores: 8,
      memTotalKib: 1_000_000,
      memAvailableKib: 250_000,
    });
    world.daemon.stats.set(instanceContainer, {
      cpuNanos: 4_000_000_000,
      memoryBytes: 300,
      memoryLimitBytes: 1000,
      pids: 3,
    });

    const first = await takeSample(world.deps, null);
    expect(first.sample.sessions).toHaveLength(1);
    expect(first.sample.sessions[0]).toMatchObject({
      processes: 2,
      cpuCores: 0,
      memoryBytes: 400 * 4096,
      title: SESSION_TITLE,
    });
    expect(first.sample.services[0]?.cpuCores).toBe(0);
    expect(first.sample.machine).toEqual({
      cores: 8,
      cpuFraction: 0,
      memoryUsedBytes: 750_000 * 1024,
      memoryTotalBytes: 1_000_000 * 1024,
    });

    // 5 s later: pid 12 used 250 ticks (2.5 s) itself, 150 more as a new child 13 and a waited-for
    // grandchild that ended (cutime 50), pid 10 used nothing; the container used 10 s of CPU
    advance(world, 5);
    await proc.set({ pid: 10, parentPid: 1, name: 'bwrap', utime: 100, rssPages: 100 });
    await proc.set({
      pid: 12,
      parentPid: 10,
      name: 'claude',
      utime: 750,
      cutime: 50,
      rssPages: 300,
    });
    await proc.set({
      pid: 13,
      parentPid: 12,
      name: 'bash',
      utime: 100,
      rssPages: 50,
      cmdline: ['bun', 'run', 'test'],
    });
    await proc.setMachine({
      cpu: [1000 + 2000, 0, 0, 9000 + 2000, 0, 0, 0, 0],
      cores: 8,
      memTotalKib: 1_000_000,
      memAvailableKib: 250_000,
    });
    world.daemon.stats.set(instanceContainer, {
      cpuNanos: 14_000_000_000,
      memoryBytes: 300,
      memoryLimitBytes: 1000,
      pids: 3,
    });
    const second = await takeSample(world.deps, first.memory);
    // (250 + 50 + 100) ticks over 5 s = 0.8 cores
    expect(second.sample.sessions[0]?.cpuCores).toBeCloseTo(0.8, 10);
    expect(second.sample.sessions[0]?.heaviest).toEqual({
      command: 'bun run test',
      memoryBytes: 50 * 4096,
    });
    expect(second.sample.services[0]?.cpuCores).toBeCloseTo(2, 10);
    expect(second.sample.machine?.cpuFraction).toBeCloseTo(0.5, 10);

    // a pid reused by a process with less CPU time than the one before, and a container that
    // restarted (its counter went back): 0, not negative
    advance(world, 5);
    await proc.set({ pid: 12, parentPid: 10, name: 'claude', utime: 5, rssPages: 300 });
    world.daemon.stats.set(instanceContainer, {
      cpuNanos: 1_000,
      memoryBytes: 300,
      memoryLimitBytes: 1000,
      pids: 3,
    });
    const third = await takeSample(world.deps, second.memory);
    expect(third.sample.sessions[0]?.cpuCores).toBe(0);
    expect(third.sample.services[0]?.cpuCores).toBe(0);
  });

  // Bug caught: a daemon that is down (or a container that fails) taking the sessions, or the whole
  // cycle, with it; a failure with no message the Machine tab can show; /proc unreadable failing
  // the cycle instead of leaving the machine out; a session whose run ended before the walk, or
  // whose row is gone, counted.
  test('a source that fails costs only its figures and is named', async () => {
    const endedRun = crypto.randomUUID();
    const rowless = crypto.randomUUID();
    const world = worldOver({
      runPids: () => [
        [10, sessionA],
        [77, endedRun],
        [10, rowless],
      ],
    });
    await proc.set({ pid: 10, parentPid: 1, name: 'bwrap', rssPages: 1 });
    // no /proc/stat or /proc/meminfo in the folder
    world.daemon.stats.set(
      instanceContainer,
      new DaemonError('The services daemon did not answer', 0),
    );

    const { sample } = await takeSample(world.deps, null);
    expect(sample.sessions.map(({ sessionId }) => sessionId)).toEqual([sessionA]);
    expect(sample.services).toEqual([]);
    expect(sample.machine).toBeNull();
    expect(sample.problems.map(({ source }) => source).toSorted()).toEqual(['machine', 'services']);
    expect(sample.problems.find(({ source }) => source === 'services')?.message).toBe(
      'The services daemon did not answer',
    );
  });
});
