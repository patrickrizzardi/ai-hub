import type { Sample } from './sampleCycle';

/*
 * Folds the sampler's readings into the history's rows, one per series per minute (history.ts
 * stores them). A pure value holder with no timer and no database: `add` takes a reading and hands
 * back the rows of the minute that has just ended, once a reading of a later minute arrives.
 *
 * A row's figures are averages over the minute's readings, the series counting 0 in a reading where
 * it was not running (a session that ran for 20 s of a minute averages a third of its use, which is
 * what it used of that minute), and memoryPeakBytes is the highest reading it had. The machine row
 * averages over the readings that could read /proc, and has null figures when none could.
 */

export const MINUTE_MS = 60_000;

export interface HistoryRow {
  // the start of the minute
  minute: Date;
  scope: 'session' | 'service' | 'machine';
  subjectId: string;
  userId: number | null;
  projectId: number | null;
  title: string | null;
  agentName: string | null;
  service: string | null;
  version: string | null;
  cpuCores: number | null;
  memoryBytes: number | null;
  memoryPeakBytes: number | null;
  capacityCores: number | null;
  capacityMemoryBytes: number | null;
  // the readings the minute held, which a row written twice for one minute is merged by
  samples: number;
}

interface Running {
  identity: Pick<
    HistoryRow,
    'scope' | 'subjectId' | 'userId' | 'projectId' | 'title' | 'agentName' | 'service' | 'version'
  >;
  cpuSum: number;
  memorySum: number;
  peak: number;
}

export interface MinuteAggregator {
  add: (sample: Sample) => Array<HistoryRow>;
  // the rows of the minute in progress, which is then empty (the hub is stopping)
  flush: () => Array<HistoryRow>;
}

export const createMinuteAggregator = (): MinuteAggregator => {
  let minuteStart: number | null = null;
  let readings = 0;
  const series = new Map<string, Running>();
  let machine: { cpuSum: number; memorySum: number; peak: number; count: number } | null = null;
  let capacity: { cores: number; memoryBytes: number } | null = null;

  const flush = (): Array<HistoryRow> => {
    if (minuteStart === null || readings === 0) return [];
    const minute = new Date(minuteStart);
    const rows: Array<HistoryRow> = [...series.values()].map((running) => ({
      minute,
      ...running.identity,
      cpuCores: running.cpuSum / readings,
      memoryBytes: Math.round(running.memorySum / readings),
      memoryPeakBytes: Math.round(running.peak),
      capacityCores: null,
      capacityMemoryBytes: null,
      samples: readings,
    }));
    rows.push({
      minute,
      scope: 'machine',
      subjectId: '',
      userId: null,
      projectId: null,
      title: null,
      agentName: null,
      service: null,
      version: null,
      cpuCores: machine === null ? null : machine.cpuSum / machine.count,
      memoryBytes: machine === null ? null : Math.round(machine.memorySum / machine.count),
      memoryPeakBytes: machine === null ? null : Math.round(machine.peak),
      capacityCores: capacity?.cores ?? null,
      capacityMemoryBytes: capacity?.memoryBytes ?? null,
      samples: readings,
    });
    minuteStart = null;
    readings = 0;
    series.clear();
    machine = null;
    capacity = null;
    return rows;
  };

  const note = (key: string, identity: Running['identity'], cpu: number, memory: number): void => {
    const running = series.get(key) ?? { identity, cpuSum: 0, memorySum: 0, peak: 0 };
    running.cpuSum += cpu;
    running.memorySum += memory;
    running.peak = Math.max(running.peak, memory);
    series.set(key, running);
  };

  return {
    add: (sample) => {
      const sampleMinute = Math.floor(sample.at / MINUTE_MS) * MINUTE_MS;
      const ended = minuteStart !== null && sampleMinute !== minuteStart ? flush() : [];
      minuteStart = sampleMinute;
      readings += 1;
      for (const session of sample.sessions) {
        // a session with no owner is in no one's history (the table's series check)
        if (session.userId === null) continue;
        note(
          `session:${session.sessionId}`,
          {
            scope: 'session',
            subjectId: session.sessionId,
            userId: session.userId,
            projectId: session.projectId,
            title: session.title,
            agentName: session.agentName,
            service: null,
            version: null,
          },
          session.cpuCores,
          session.memoryBytes,
        );
      }
      for (const service of sample.services) {
        note(
          `service:${service.instanceId}`,
          {
            scope: 'service',
            subjectId: String(service.instanceId),
            userId: service.userId,
            projectId: service.projectId,
            title: null,
            agentName: null,
            service: service.service,
            version: service.version,
          },
          service.cpuCores,
          service.memoryBytes,
        );
      }
      if (sample.machine !== null) {
        const used = sample.machine.memoryUsedBytes;
        machine ??= { cpuSum: 0, memorySum: 0, peak: 0, count: 0 };
        machine.cpuSum += sample.machine.cpuFraction * sample.machine.cores;
        machine.memorySum += used;
        machine.peak = Math.max(machine.peak, used);
        machine.count += 1;
        capacity = { cores: sample.machine.cores, memoryBytes: sample.machine.memoryTotalBytes };
      }
      return ended;
    },
    flush,
  };
};
