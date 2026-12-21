import type { RefObject } from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export const pinThreshold = 24;

const jumpMs = 250;

const screensForInstantJump = 3;

interface EndState {
  readonly atEnd: boolean;
  readonly unseen: number;
}

export interface EndTracking {
  readonly end: EndState;
  readonly reportEnd: () => void;
  readonly jumpToEnd: () => void;
}

const prefersReducedMotion = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const useEndTracking = (
  scroller: RefObject<HTMLDivElement | null>,
  pinned: RefObject<boolean>,
  countKeys: ReadonlyArray<string>,
): EndTracking => {
  const [end, setEnd] = useState<EndState>({ atEnd: true, unseen: 0 });
  const latestKeys = useRef(countKeys);
  const seen = useRef<ReadonlySet<string> | null>(null);
  const jumping = useRef<number | null>(null);

  useLayoutEffect((): void => {
    latestKeys.current = countKeys;
  });

  const reportEnd = useCallback((): void => {
    const element = scroller.current;
    if (element === null) {
      return;
    }
    const atEnd =
      pinned.current &&
      element.scrollHeight - element.scrollTop - element.clientHeight < pinThreshold;
    if (atEnd || (seen.current === null && latestKeys.current.length > 0)) {
      seen.current = new Set(latestKeys.current);
    }
    const held = seen.current;
    const unseen =
      atEnd || held === null ? 0 : latestKeys.current.filter((key) => !held.has(key)).length;
    setEnd((before) =>
      before.atEnd === atEnd && before.unseen === unseen ? before : { atEnd, unseen },
    );
  }, [scroller]);

  const jumpToEnd = useCallback((): void => {
    const element = scroller.current;
    if (element === null) {
      return;
    }
    if (jumping.current !== null) {
      cancelAnimationFrame(jumping.current);
    }
    pinned.current = true;
    const from = element.scrollTop;
    const distance = element.scrollHeight - from - element.clientHeight;
    if (distance >= screensForInstantJump * element.clientHeight || prefersReducedMotion()) {
      element.scrollTop = element.scrollHeight;
      return;
    }
    const startedAt = performance.now();
    const step = (now: number): void => {
      const progress = Math.min(1, (now - startedAt) / jumpMs);
      const target = element.scrollHeight - element.clientHeight;
      element.scrollTop = from + (target - from) * (1 - (1 - progress) ** 3);
      jumping.current = progress < 1 ? requestAnimationFrame(step) : null;
    };
    jumping.current = requestAnimationFrame(step);
  }, [scroller, pinned]);

  useEffect(
    (): (() => void) => () => {
      if (jumping.current !== null) {
        cancelAnimationFrame(jumping.current);
      }
    },
    [],
  );

  return { end, reportEnd, jumpToEnd };
};
