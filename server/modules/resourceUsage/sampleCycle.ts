import type { ContainerStats } from '../services/daemon';
import { DaemonError } from '../services/daemon';
import type { ResourceProblem } from '../../../shared/validation/ResourceUsage';
import {
  CLOCK_TICKS_PER_SECOND,
  readCommand,
  readMachine,
  readProcessTable,
  toolProcesses,
  treeOf,
} from './procTree';
import type { MachineCpuTimes, ProcessReading } from './procTree';

/*
 * One sampling cycle: reads every live session's process tree from /proc, every service container's
 * stats from the services daemon, and the machine's CPU and memory, and turns the cumulative CPU
 * counters into rates from the cycle before (`before`). It reads and computes; it stores nothing and
 * owns no timer (sampler.ts does), and it reaches /proc, the daemon and the database only through
 * `deps`, so a test gives it a stand-in folder and daemon with no waiting.
 *
 * A source that cannot be read costs only its own figures: the cycle goes on and says what failed in
 * `problems` (a daemon that is down leaves the sessions in the sample). A process that ends mid-read
 * is normal and skipped (procTree.ts). Time and memory per cycle: O(p + s + c), p the processes in
 * the hub's container, s live sessions, c service containers; the container calls run side by side.
 */

export interface SessionMeta {
  userId: number | null;
  projectId: number | null;
  agentId: number | null;
  agentName: string | null;
  title: string | null;
}

export interface InstanceMeta {
  instanceId: number;
  service: string;
  version: string;
  containerName: string;
  projectId: number;
  userId: number;
}

// What /proc says of one session's tree.
export interface SessionReading {
  sessionId: string;
  processes: number;
  cpuCores: number;
  memoryBytes: number;
  heaviest: { command: string; memoryBytes: number } | null;
}

export interface SessionSample extends SessionMeta, SessionReading {}

export interface ServiceSample extends InstanceMeta {
  cpuCores: number;
  memoryBytes: number;
  memoryLimitBytes: number;
  pids: number;
}

export interface MachineSample {
  cores: number;
  cpuFraction: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
}

export interface Sample {
  // when the cycle began, ms since the epoch
  at: number;
  sessions: Array<SessionSample>;
  services: Array<ServiceSample>;
  machine: MachineSample | null;
  problems: Array<ResourceProblem>;
}

// What a cycle keeps for the next: the cumulative counters it read, and when.
export interface CycleMemory {
  monoMs: number;
  pidTicks: Map<number, number>;
  containerNanos: Map<string, number>;
  machine: Pick<MachineCpuTimes, 'busy' | 'total'> | null;
}

export interface SampleDeps {
  procRoot: string;
  // the live runs as [bwrap pid, session id] (runPids.ts)
  runPids: () => Array<[number, string]>;
  containerStats: (name: string) => Promise<ContainerStats | null>;
  // what the database knows of the sessions, by id (a session it does not know is left out)
  loadSessions: (sessionIds: Array<string>) => Promise<Map<string, SessionMeta>>;
  // the service containers that may be running
  loadInstances: () => Promise<Array<InstanceMeta>>;
  clock: () => { wallMs: number; monoMs: number };
}

const NANOS_PER_SECOND = 1e9;

// What a rate is taken over: the cycle before, and the seconds since it (null at the first cycle).
interface Interval {
  before: CycleMemory | null;
  seconds: number | null;
}

const sessionsRead = async (
  deps: SampleDeps,
  { before, seconds }: Interval,
  pidTicks: Map<number, number>,
): Promise<Array<SessionReading>> => {
  const live = deps.runPids();
  if (live.length === 0) return [];
  const table: Array<ProcessReading> = await readProcessTable(deps.procRoot);
  const read = await Promise.all(
    live.map(async ([rootPid, sessionId]): Promise<SessionReading | null> => {
      const tree = treeOf(table, rootPid);
      // the run's sandbox ended since the table was read, or has not appeared yet
      if (tree.members.length === 0) return null;
      let tickDelta = 0;
      let memoryBytes = 0;
      for (const { reading } of tree.members) {
        pidTicks.set(reading.pid, reading.cpuTicks);
        memoryBytes += reading.rssBytes;
        // a process the last cycle did not see started since: all its time is new
        const earlier =
          before === null ? reading.cpuTicks : (before.pidTicks.get(reading.pid) ?? 0);
        tickDelta += Math.max(0, reading.cpuTicks - earlier);
      }
      const heaviestTool = toolProcesses(tree).reduce<ProcessReading | null>(
        (heaviest, process) =>
          heaviest === null || process.rssBytes > heaviest.rssBytes ? process : heaviest,
        null,
      );
      const command =
        heaviestTool === null ? null : await readCommand(heaviestTool.pid, deps.procRoot);
      return {
        sessionId,
        processes: tree.members.length,
        cpuCores:
          seconds === null || seconds <= 0 ? 0 : tickDelta / CLOCK_TICKS_PER_SECOND / seconds,
        memoryBytes,
        heaviest:
          heaviestTool === null || command === null
            ? null
            : { command, memoryBytes: heaviestTool.rssBytes },
      };
    }),
  );
  return read.filter((tree) => tree !== null);
};

const servicesRead = async (
  deps: SampleDeps,
  instances: Array<InstanceMeta>,
  { before, seconds }: Interval,
  containerNanos: Map<string, number>,
): Promise<{ services: Array<ServiceSample>; failure: string | null }> => {
  const settled = await Promise.allSettled(
    instances.map(async (instance) => ({
      instance,
      stats: await deps.containerStats(instance.containerName),
    })),
  );
  const services: Array<ServiceSample> = [];
  let failure: string | null = null;
  for (const result of settled) {
    if (result.status === 'rejected') {
      // a DaemonError's message is written to be shown; any other failure is not
      failure ??=
        result.reason instanceof DaemonError
          ? result.reason.message
          : 'A service container’s figures could not be read';
      if (!(result.reason instanceof DaemonError)) {
        console.error('Reading a service container’s stats failed', result.reason);
      }
      continue;
    }
    const { instance, stats } = result.value;
    // no such container: the instance is not running
    if (stats === null) continue;
    containerNanos.set(instance.containerName, stats.cpuNanos);
    const earlier = before?.containerNanos.get(instance.containerName);
    const nanos = earlier === undefined ? 0 : Math.max(0, stats.cpuNanos - earlier);
    services.push({
      ...instance,
      cpuCores: seconds === null || seconds <= 0 ? 0 : nanos / NANOS_PER_SECOND / seconds,
      memoryBytes: stats.memoryBytes,
      memoryLimitBytes: stats.memoryLimitBytes,
      pids: stats.pids,
    });
  }
  return { services, failure };
};

const problemOf = (
  source: ResourceProblem['source'],
  error: unknown,
  message: string,
): ResourceProblem => {
  console.error(`Reading the ${source} for resource use failed`, error);
  return { source, message };
};

/*
 * Takes one sample. `before` is the memory of the cycle before, or null at the first cycle, which
 * reads 0 CPU everywhere (a rate needs two readings). Throws only when the database lookups do;
 * sampler.ts catches that at its boundary.
 */
export const takeSample = async (
  deps: SampleDeps,
  before: CycleMemory | null,
): Promise<{ sample: Sample; memory: CycleMemory }> => {
  const { wallMs, monoMs } = deps.clock();
  const interval: Interval = {
    before,
    seconds: before === null ? null : (monoMs - before.monoMs) / 1000,
  };
  const pidTicks = new Map<number, number>();
  const containerNanos = new Map<string, number>();
  const problems: Array<ResourceProblem> = [];

  const [sessionReadings, machineRead, instances] = await Promise.all([
    sessionsRead(deps, interval, pidTicks).catch((error: unknown) => {
      problems.push(problemOf('sessions', error, 'The sessions’ processes could not be read'));
      return [];
    }),
    readMachine(deps.procRoot).catch((error: unknown) => {
      problems.push(
        problemOf('machine', error, 'The machine’s CPU and memory could not be read from /proc'),
      );
      return null;
    }),
    deps.loadInstances(),
  ]);

  const metaOf = await deps.loadSessions(sessionReadings.map(({ sessionId }) => sessionId));
  const sessions: Array<SessionSample> = [];
  for (const reading of sessionReadings) {
    const meta = metaOf.get(reading.sessionId);
    // a session whose row is gone belongs to nobody
    if (meta !== undefined) sessions.push({ ...reading, ...meta });
  }

  const { services, failure } = await servicesRead(deps, instances, interval, containerNanos);
  if (failure !== null) problems.push({ source: 'services', message: failure });

  let machine: MachineSample | null = null;
  let machineCounters: CycleMemory['machine'] = null;
  if (machineRead !== null) {
    const { cpu, memory } = machineRead;
    const earlier = before?.machine ?? null;
    const busyDelta = earlier === null ? 0 : cpu.busy - earlier.busy;
    const totalDelta = earlier === null ? 0 : cpu.total - earlier.total;
    machine = {
      cores: cpu.cores,
      cpuFraction: totalDelta > 0 ? Math.min(1, Math.max(0, busyDelta / totalDelta)) : 0,
      memoryUsedBytes: memory.usedBytes,
      memoryTotalBytes: memory.totalBytes,
    };
    machineCounters = { busy: cpu.busy, total: cpu.total };
  }

  return {
    sample: { at: wallMs, sessions, services, machine, problems },
    memory: { monoMs, pidTicks, containerNanos, machine: machineCounters },
  };
};
