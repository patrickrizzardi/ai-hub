/*
 * Decides when a process tree has been idle: using under cpuPercent of one core and writing no new
 * output. Pure: the caller samples the tree and the clock, so a test drives it with numbers.
 *
 * CPU is judged over a trailing window (not per sample) so a tree that works in short bursts is
 * judged by its average, and a single quiet sample between two busy ones is not idleness. A burst
 * keeps the tree "active" until it has left the window, so idleness is reported at most one window
 * late. O(samples in the window) time and memory per observation.
 */

export interface IdleSample {
  nowMs: number;
  // CPU time the tree has used since the first sample, never decreasing
  cpuMsTotal: number;
  // size of the output the tree writes, or null when it cannot be measured
  outputBytes: number | null;
}

export interface IdleTracker {
  // Takes one sample. selfWatching marks a tree that watches its own idleness (a running hub-wait),
  // which counts as active. Returns how long the tree has been idle and whether this sample was active.
  observe: (sample: IdleSample, selfWatching?: boolean) => { idleMs: number; active: boolean };
}

export const createIdleTracker = ({
  startMs,
  cpuPercent,
  windowMs,
}: {
  startMs: number;
  cpuPercent: number;
  windowMs: number;
}): IdleTracker => {
  let lastActiveMs = startMs;
  let lastOutputBytes: number | null = null;
  let looked = false;
  let window: Array<{ nowMs: number; cpuMsTotal: number }> = [];

  return {
    observe: ({ nowMs, cpuMsTotal, outputBytes }, selfWatching = false) => {
      window.push({ nowMs, cpuMsTotal });
      // keep one sample from before the window, so the window is a full one once it has filled
      const firstInWindow = window.findIndex((sample) => sample.nowMs >= nowMs - windowMs);
      window = window.slice(Math.max(0, firstInWindow - 1));
      const [oldest] = window;
      const elapsedMs = oldest === undefined ? 0 : nowMs - oldest.nowMs;
      const busy =
        oldest !== undefined &&
        elapsedMs > 0 &&
        (cpuMsTotal - oldest.cpuMsTotal) / elapsedMs >= cpuPercent / 100;
      // the first look at the output only sets the baseline: what was there before is not activity
      const wrote = looked && outputBytes !== null && outputBytes !== lastOutputBytes;
      lastOutputBytes = outputBytes;
      looked = true;
      const active = busy || wrote || selfWatching;
      if (active) lastActiveMs = nowMs;
      return { idleMs: nowMs - lastActiveMs, active };
    },
  };
};
