import { liveRunPids } from './runPids';
import { createMinuteAggregator } from './minuteAggregator';
import { loadRunningInstances, loadSessionMeta } from './attribution';
import { pruneRows, saveRows } from './history';
import { takeSample } from './sampleCycle';
import type { CycleMemory, Sample, SampleDeps } from './sampleCycle';
import { statsDaemon } from '../services/services';
import { RESOURCE_SAMPLE_INTERVAL_MS } from '../../../shared/validation/ResourceUsage';

/*
 * The resource sampler's loop, started from main.ts: a cycle (sampleCycle.ts) every 5 s, the latest
 * reading kept in memory for the live endpoint, and the readings folded into one history row per
 * series per minute (minuteAggregator.ts), written and pruned (history.ts) when a minute ends.
 *
 * One timer chain in the hub process, never two cycles at once: the next cycle is timed from the end
 * of the one before, so a slow daemon stretches the interval and never stacks cycles. A cycle or
 * write that fails is logged and the chain goes on; a minute whose write failed is lost, not retried
 * (the next minute's rows stand on their own). A test drives cycles with runSamplerCycle.
 */

let latest: Sample | null = null;

// The latest reading, or null before the first cycle has finished.
export const latestSample = (): Sample | null => latest;

// Forgets the latest reading (a test's reset).
export const clearLatestSample = (): void => {
  latest = null;
};

export interface Sampler {
  // one cycle, then the history write and prune when it closed a minute; resolves when done
  runCycle: () => Promise<void>;
  // runs a cycle at once and then every 5 s after the end of the one before
  start: () => void;
  stop: () => void;
}

export const createSampler = (deps: SampleDeps): Sampler => {
  const aggregator = createMinuteAggregator();
  let memory: CycleMemory | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const runCycle = async (): Promise<void> => {
    try {
      const { sample, memory: nextMemory } = await takeSample(deps, memory);
      memory = nextMemory;
      latest = sample;
      const closed = aggregator.add(sample);
      if (closed.length > 0) {
        await saveRows(closed);
        await pruneRows(new Date(sample.at));
      }
    } catch (error) {
      console.error('A resource sampling cycle failed', error);
    }
  };

  const pass = async (): Promise<void> => {
    await runCycle();
    if (!stopped) schedule(RESOURCE_SAMPLE_INTERVAL_MS);
  };
  const schedule = (delayMs: number): void => {
    // unref: a pending wait must not keep the process alive past a shutdown
    timer = setTimeout(() => void pass(), delayMs);
    timer.unref();
  };

  return {
    runCycle,
    start: () => schedule(0),
    stop: () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
    },
  };
};

// The hub's own sampler: /proc, the services daemon and the database. Starts at once; returns the
// function that stops it.
export const startResourceSampler = (): (() => void) => {
  const sampler = createSampler({
    procRoot: '/proc',
    runPids: liveRunPids,
    containerStats: async (name) => statsDaemon().containerStats(name),
    loadSessions: loadSessionMeta,
    loadInstances: loadRunningInstances,
    clock: () => ({ wallMs: Date.now(), monoMs: performance.now() }),
  });
  sampler.start();
  return sampler.stop;
};
