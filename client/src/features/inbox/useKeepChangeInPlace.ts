import { useCallback, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

const scrollParentOf = (element: HTMLElement): HTMLElement | null => {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === 'auto' || overflowY === 'scroll') {
      return parent;
    }
  }
  return null;
};

const firstChangeOnScreen = (frame: HTMLElement, scroller: HTMLElement): HTMLElement | null => {
  const view = scroller.getBoundingClientRect();
  return (
    Array.from(frame.querySelectorAll<HTMLElement>('[data-anchor]')).find((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return bottom > view.top && top < view.bottom;
    }) ?? null
  );
};

export const useKeepChangeInPlace = (
  frameRef: RefObject<HTMLElement | null>,
): { readonly remember: () => void } => {
  const kept = useRef<{ anchor: string | null; top: number } | null>(null);
  const remember = useCallback((): void => {
    const frame = frameRef.current;
    const scroller = frame === null ? null : scrollParentOf(frame);
    const row = frame === null || scroller === null ? null : firstChangeOnScreen(frame, scroller);
    if (frame === null || scroller === null) {
      kept.current = null;
    } else if (row === null) {
      const view = scroller.getBoundingClientRect();
      const { top, bottom } = frame.getBoundingClientRect();
      kept.current =
        bottom > view.top && top < view.bottom ? { anchor: null, top: view.top } : null;
    } else {
      kept.current = { anchor: row.dataset['anchor'] ?? '', top: row.getBoundingClientRect().top };
    }
  }, [frameRef]);
  useLayoutEffect(() => {
    const frame = frameRef.current;
    const wanted = kept.current;
    kept.current = null;
    const scroller = frame === null ? null : scrollParentOf(frame);
    if (frame === null || scroller === null || wanted === null) {
      return;
    }
    const row =
      wanted.anchor === null
        ? frame
        : Array.from(frame.querySelectorAll<HTMLElement>('[data-anchor]')).find(
            (candidate) => candidate.dataset['anchor'] === wanted.anchor,
          );
    if (row !== undefined) {
      scroller.scrollTop += row.getBoundingClientRect().top - wanted.top;
    }
  });
  return { remember };
};
