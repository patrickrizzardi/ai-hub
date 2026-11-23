import { useEffect, useRef, useState } from 'react';

/** How long "Updated live" shows after an agent's new version. */
const LIVE_CUE_MS = 10_000;

/** True from an agent's new version until the cue has been shown for LIVE_CUE_MS. */
export const useLiveCue = (version: number): boolean => {
  const previous = useRef<number | null>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const before = previous.current;
    previous.current = version;
    if (before === null || version <= before) {
      return undefined;
    }
    setLive(true);
    const timer = setTimeout(() => setLive(false), LIVE_CUE_MS);
    return (): void => clearTimeout(timer);
  }, [version]);
  return live;
};

/**
 * The ids whose version went up an agent's update ago (within LIVE_CUE_MS), for a set of frames.
 * O(n) time per change, where n is the frame count.
 */
export const useLiveCues = (versions: Readonly<Record<string, number>>): ReadonlySet<string> => {
  const previous = useRef<Readonly<Record<string, number>> | null>(null);
  const [live, setLive] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const before = previous.current;
    previous.current = versions;
    if (before === null) {
      return;
    }
    for (const [id, version] of Object.entries(versions)) {
      const held = before[id];
      if (held === undefined || version <= held) {
        continue;
      }
      setLive((current) => new Set(current).add(id));
      clearTimeout(timers.current.get(id));
      timers.current.set(
        id,
        setTimeout(() => {
          setLive((current) => new Set([...current].filter((other) => other !== id)));
          timers.current.delete(id);
        }, LIVE_CUE_MS),
      );
    }
  }, [versions]);
  useEffect(
    () => (): void => {
      for (const timer of timers.current.values()) {
        clearTimeout(timer);
      }
    },
    [],
  );
  return live;
};
