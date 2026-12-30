import { useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

/**
 * Makes a change that adds, removes or swaps the control holding focus, then moves focus to
 * `target` once the change is on screen: the new field, the neighbour of a removed row, the button
 * that replaced the pressed one. Without it, focus falls to the page when its control goes.
 */
export const changeThenFocus = (
  change: () => void,
  target: () => HTMLElement | null | undefined,
): void => {
  flushSync(change);
  target()?.focus();
};

/** The control named `name` inside `root`, for a `changeThenFocus` target. */
export const namedIn = (root: HTMLElement | null, name: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`[aria-label="${name.replace(/["\\]/g, '\\$&')}"]`) ?? null;

/**
 * When a control that may hold focus goes away for a reason the user did not press here (an answer
 * arrived, a push changed the row), focus lands on `fallback` instead of the page, but only when it
 * fell to the page: focus the user moved elsewhere stays where they put it.
 */
export const useFocusFallback = (
  present: boolean,
  fallback: () => HTMLElement | null | undefined,
): void => {
  const was = useRef(present);
  useLayoutEffect(() => {
    const fell = document.activeElement === null || document.activeElement === document.body;
    if (was.current && !present && fell) {
      fallback()?.focus();
    }
    was.current = present;
  });
};
