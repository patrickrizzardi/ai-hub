import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { startFakeProc } from '../../test/fakeProc';
import type { FakeProc } from '../../test/fakeProc';
import { DaemonError } from '../services/daemon';
import type { ContainerStats } from '../services/daemon';
import { createMinuteAggregator, MINUTE_MS } from './minuteAggregator';
import {
  parseMachineCpu,
  parseMachineMemory,
  parseStat,
  readProcessTable,
  toolProcesses,
  treeOf,
} from './procTree';
import { takeSample } from './sampleCycle';
import type { InstanceMeta, Sample, SampleDeps, SessionMeta } from './sampleCycle';

/*
 * The resource sampler's readers and arithmetic, over a stand-in /proc folder (test/fakeProc.ts)
 * and a daemon given as a function, with the clock in the test's hand so nothing waits. High tier:
 * the figures the owner decides what to stop by (CPU and memory per session and project), so a
 * misparsed field, a tree that takes another session's process, a rate that loses a short command's
 * CPU or goes negative, and a minute's average wrong, are the bugs these catch.
 */

let proc: FakeProc;

beforeEach(async () => {
  proc = await startFakeProc();
});

afterEach(async () => {
  await proc.stop();
});

describe('parseStat', () => {
  // Bug caught: counting fields from the start of the line, so a process named "a b) c" (a name
  // may hold spaces and parentheses) shifts every field and reads the wrong CPU and memory.
  test('reads the fields after the last parenthesis, and sums the waited-for children', () => {
    const line = `42 (a b) c) S 7 0 0 0 0 0 0 0 0 0 100 20 3 4 20 0 1 0 0 0 5 0 0`;
    expect(parseStat(line)).toEqual({
      pid: 42,
      name: 'a b) c',
      parentPid: 7,
      cpuTicks: 127,
      rssBytes: 5 * 4096,
    });
    expect(parseStat('garbage')).toBeNull();
  });
});

describe('the machine files', () => {
  // Bug caught: counting idle or iowait as busy, adding guest time twice, or taking MemFree for
  // available memory (the machine would read as full with a warm page cache).
  test('busy is all but idle and iowait; used is total less available', () => {
    const text = 'cpu  100 10 50 800 40 5 5 0 99 99\ncpu0 1 1 1 1 1 1 1 1\ncpu1 1 1 1 1 1 1 1 1\n';
    expect(parseMachineCpu(text)).toEqual({ busy: 170, total: 1010, cores: 2 });
    expect(parseMachineMemory('MemTotal: 1000 kB\nMemFree: 1 kB\nMemAvailable: 400 kB\n')).toEqual({
      usedBytes: 600 * 1024,
      totalBytes: 1000 * 1024,
    });
    expect(() => parseMachineCpu('intr 1')).toThrow('no cpu line');
    expect(() => parseMachineMemory('MemTotal: 1 kB\n')).toThrow('MemAvailable');
  });
});

describe('the process tree', () => {
  // Bug caught: a tree that takes a process of another session or the hub's own, one that loops on
  // a pid that is its own ancestor, one that fails when a process ended after the listing (a
  // folder with no stat file), and a tool list that includes the CLI's own processes.
  test('walks down from the root only, skips what ended, and lists the CLI’s children', async () => {
    await proc.set({ pid: 10, parentPid: 1, name: 'bwrap', rssPages: 1 });
    await proc.set({ pid: 11, parentPid: 10, name: 'bun', rssPages: 2 });
    await proc.set({ pid: 12, parentPid: 11, name: 'claude', rssPages: 4 });
    await proc.set({ pid: 13, parentPid: 12, name: 'bash', rssPages: 8 });
    await proc.set({
      pid: 14,
      parentPid: 13,
      name: 'bun',
      rssPages: 16,
      cmdline: ['bun', 'run', 'test'],
    });
    await proc.set({ pid: 20, parentPid: 1, name: 'other', rssPages: 1000 });
    await proc.set({ pid: 99, parentPid: 12, name: 'gone' });
    await proc.end(99);
    // a folder the process left half-removed
    await Bun.write(`${proc.root}/98/cmdline`, '');

    const table = await readProcessTable(proc.root);
    const tree = treeOf(table, 10);
    expect(tree.members.map(({ reading }) => reading.pid)).toEqual([10, 11, 12, 13, 14]);
    expect(tree.members.map(({ depth }) => depth)).toEqual([0, 1, 2, 3, 4]);
    expect(toolProcesses(tree).map(({ pid }) => pid)).toEqual([13, 14]);
    expect(treeOf(table, 555).members).toEqual([]);
  });
});

const NO_META: SessionMeta = {
  userId: 1,
  projectId: 5,
  agentId: 2,
  agentName: 'builder',
  title: 'Cart fix',
};

const INSTANCE: InstanceMeta = {
  instanceId: 9,
  service: 'postgres',
  version: '18',
  containerName: 'hub-svc-postgres-key',
  projectId: 5,
  userId: 1,
};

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
    runPids: () => [[10, 'session-a']],
    containerStats: async (name) => {
      const stats = daemon.stats.get(name) ?? null;
      if (stats instanceof Error) throw stats;
      return stats;
    },
    loadSessions: async (ids) => new Map(ids.map((id) => [id, NO_META])),
    loadInstances: async () => [INSTANCE],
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
    world.daemon.stats.set(INSTANCE.containerName, {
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
      title: 'Cart fix',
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
    world.daemon.stats.set(INSTANCE.containerName, {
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
    world.daemon.stats.set(INSTANCE.containerName, {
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
    const world = worldOver({
      runPids: () => [
        [10, 'session-a'],
        [77, 'ended'],
        [10, 'no-row'],
      ],
      loadSessions: async (ids) =>
        new Map(ids.filter((id) => id !== 'no-row').map((id) => [id, NO_META])),
    });
    await proc.set({ pid: 10, parentPid: 1, name: 'bwrap', rssPages: 1 });
    // no /proc/stat or /proc/meminfo in the folder
    world.daemon.stats.set(
      INSTANCE.containerName,
      new DaemonError('The services daemon did not answer', 0),
    );

    const { sample } = await takeSample(world.deps, null);
    expect(sample.sessions.map(({ sessionId }) => sessionId)).toEqual(['session-a']);
    expect(sample.services).toEqual([]);
    expect(sample.machine).toBeNull();
    expect(sample.problems.map(({ source }) => source).toSorted()).toEqual(['machine', 'services']);
    expect(sample.problems.find(({ source }) => source === 'services')?.message).toBe(
      'The services daemon did not answer',
    );
  });
});

const sampleAt = (
  iso: string,
  sessionMemory: number | null,
  sessionCpu = 1,
  machineUsed = 1000,
): Sample => ({
  at: Date.parse(iso),
  sessions:
    sessionMemory === null
      ? []
      : [
          {
            sessionId: 'session-a',
            processes: 1,
            cpuCores: sessionCpu,
            memoryBytes: sessionMemory,
            heaviest: null,
            ...NO_META,
          },
        ],
  services: [],
  machine: { cores: 4, cpuFraction: 0.25, memoryUsedBytes: machineUsed, memoryTotalBytes: 8000 },
  problems: [],
});

describe('the minute aggregator', () => {
  // Bug caught: an average over only the readings a series was present in (a session that ran for
  // 10 s of a minute shown as using its memory all minute), a peak that is the average, a minute
  // closed early or never, a minute with no readings of its own written, and the machine's row
  // missing in a minute nothing ran (which the history would show as a gap).
  test('averages over the minute’s readings, keeps the peak, closes on the next minute', () => {
    const aggregator = createMinuteAggregator();
    expect(aggregator.add(sampleAt('2026-11-30T12:00:00Z', 100, 2))).toEqual([]);
    expect(aggregator.add(sampleAt('2026-11-30T12:00:05Z', 300, 4))).toEqual([]);
    expect(aggregator.add(sampleAt('2026-11-30T12:00:10Z', null))).toEqual([]);
    expect(aggregator.add(sampleAt('2026-11-30T12:00:15Z', null))).toEqual([]);
    const closed = aggregator.add(sampleAt('2026-11-30T12:01:00Z', 50));
    const session = closed.find(({ scope }) => scope === 'session');
    expect(session).toMatchObject({
      minute: new Date('2026-11-30T12:00:00Z'),
      subjectId: 'session-a',
      cpuCores: 1.5,
      memoryBytes: 100,
      memoryPeakBytes: 300,
      samples: 4,
      userId: 1,
      projectId: 5,
    });
    expect(closed.find(({ scope }) => scope === 'machine')).toMatchObject({
      cpuCores: 1,
      memoryBytes: 1000,
      capacityCores: 4,
      capacityMemoryBytes: 8000,
      samples: 4,
    });
    // the open minute is handed over by flush, then nothing is left
    expect(aggregator.flush().map(({ scope }) => scope)).toEqual(['session', 'machine']);
    expect(aggregator.flush()).toEqual([]);
    expect(MINUTE_MS).toBe(60_000);
  });
});
