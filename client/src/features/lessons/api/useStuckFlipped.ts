import { useEffect, useMemo, useState } from 'react';

import type { ReviewsData } from '../logic/reviewsView';
import { flipStuck, nextStuckAtMs, serverNowMs } from '../logic/reviewsView';

export interface ReviewsNow {
  readonly data: ReviewsData;
  readonly nowMs: number;
}

export const useStuckFlipped = (data: ReviewsData | undefined): ReviewsNow | undefined => {
  const [clientNowMs, setClientNowMs] = useState(() => Date.now());

  const flipped = useMemo(
    () =>
      data === undefined
        ? undefined
        : { ...data, view: flipStuck(data.view, serverNowMs(data, clientNowMs)) },
    [data, clientNowMs],
  );

  useEffect(() => {
    if (flipped === undefined) {
      return undefined;
    }
    const stuckAtMs = nextStuckAtMs(flipped.view);
    if (stuckAtMs === null) {
      return undefined;
    }
    const waitMs = Math.max(0, stuckAtMs - serverNowMs(flipped, Date.now()));
    const timer = setTimeout(() => setClientNowMs(Date.now()), waitMs);
    return (): void => clearTimeout(timer);
  }, [flipped, clientNowMs]);

  return flipped === undefined
    ? undefined
    : { data: flipped, nowMs: serverNowMs(flipped, clientNowMs) };
};
