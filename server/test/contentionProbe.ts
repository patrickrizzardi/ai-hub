import type { ContentionSample } from './suiteBudget';
import { CONTENTION_PROBE_INTERVAL_MS } from './suiteBudget';

const PROBE_ITERATIONS = 3_000_000;

const measureSlowdown = (): number => {
  const cpuBefore = process.cpuUsage();
  const wallBefore = performance.now();
  let sum = 0;
  for (let i = 0; i < PROBE_ITERATIONS; i += 1) sum += i % 7;
  const wallMs = performance.now() - wallBefore;
  const cpu = process.cpuUsage(cpuBefore);
  const cpuMs = (cpu.user + cpu.system) / 1000;
  return sum < 0 || cpuMs <= 0 ? 1 : Math.max(1, wallMs / cpuMs);
};

export const sampleContention = (): { stop: () => ReadonlyArray<ContentionSample> } => {
  const samples: Array<ContentionSample> = [];
  let lastSampleAt = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    samples.push({ elapsedMs: now - lastSampleAt, slowdown: measureSlowdown() });
    lastSampleAt = now;
  }, CONTENTION_PROBE_INTERVAL_MS);
  return {
    stop: () => {
      clearInterval(timer);
      samples.push({ elapsedMs: performance.now() - lastSampleAt, slowdown: 1 });
      return samples;
    },
  };
};
