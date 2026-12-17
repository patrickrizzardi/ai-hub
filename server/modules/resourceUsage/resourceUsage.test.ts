import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { startFakeProc } from '../../test/fakeProc';
import type { FakeProc } from '../../test/fakeProc';
import { createMinuteAggregator, MINUTE_MS } from './minuteAggregator';
import {
  parseMachineCpu,
  parseMachineMemory,
  parseStat,
  readProcessTable,
  toolProcesses,
  treeOf,
} from './procTree';
import type { Sample, SessionMeta } from './sampleCycle';

/*
 * The resource sampler's readers and arithmetic, over a stand-in /proc folder (test/fakeProc.ts).
 * High tier: the figures the owner decides what to stop by (CPU and memory per session and
 * project), so a misparsed field, a tree that takes another session's process and a minute's
 * average wrong are the bugs these catch. The cycle that reads the database is test/sample-cycle.test.ts.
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
