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
