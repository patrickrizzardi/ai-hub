import { useState } from 'react';

import { useSlowLoad } from '../MediaBox';

type ThumbnailPhase = 'loading' | 'ready' | 'failed';

export interface Thumbnail {
  readonly phase: ThumbnailPhase;
  readonly attempt: number;
  readonly slow: boolean;
  readonly markReady: () => void;
  readonly markFailed: () => void;
  readonly retry: () => void;
}

export const useThumbnail = (): Thumbnail => {
  const [phase, setPhase] = useState<ThumbnailPhase>('loading');
  const [attempt, setAttempt] = useState(0);
  const slow = useSlowLoad(phase === 'loading');
  return {
    phase,
    attempt,
    slow,
    markReady: () => setPhase('ready'),
    markFailed: () => setPhase('failed'),
    retry: () => {
      setPhase('loading');
      setAttempt((held) => held + 1);
    },
  };
};
