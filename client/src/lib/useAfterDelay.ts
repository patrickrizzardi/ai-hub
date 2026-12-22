import { useEffect, useState } from 'react';

export const useAfterDelay = (active: boolean, ms: number): boolean => {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!active) {
      setElapsed(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setElapsed(true), ms);
    return (): void => window.clearTimeout(timer);
  }, [active, ms]);
  return active && elapsed;
};
