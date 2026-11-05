import { flushSync } from 'react-dom';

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
