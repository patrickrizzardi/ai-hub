import { useEffect, useRef } from 'react';

const BAR_SELECTOR = '[data-pause-bar]';

const inBar = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(BAR_SELECTOR) !== null;

/**
 * Each phase of the Pause all bar is a new element with its own button, so a keyboard user who
 * pressed Pause all would be dropped on the page body, a whole page of tab stops from the bar. This
 * hands focus to the bar's next enabled button when the phase changes, only if focus was last in
 * the bar (not after a click elsewhere). O(1) time and memory per event and phase change.
 */
export const useKeepBarFocus = (phase: string): void => {
  const focusWasInBar = useRef(false);

  useEffect(() => {
    const noteFocus = (event: FocusEvent): void => {
      focusWasInBar.current = inBar(event.target);
    };
    // a click on something that takes no focus leaves focus where it was, so the pointer says it
    const noteClick = (event: PointerEvent): void => {
      if (!inBar(event.target)) focusWasInBar.current = false;
    };
    document.addEventListener('focusin', noteFocus);
    document.addEventListener('pointerdown', noteClick);
    return (): void => {
      document.removeEventListener('focusin', noteFocus);
      document.removeEventListener('pointerdown', noteClick);
    };
  }, []);

  useEffect(() => {
    if (!focusWasInBar.current || inBar(document.activeElement)) return;
    document.querySelector<HTMLElement>(`${BAR_SELECTOR} button:not(:disabled)`)?.focus();
  }, [phase]);
};
