import { useEffect, useState } from 'react';

export const PHONE_QUERY = '(max-width: 760px)';
export const BELOW_DESKTOP_QUERY = '(max-width: 1023.98px)';
export const SMALL_QUERY = '(max-width: 639px)';
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

const matches = (query: string): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(query).matches;

export const prefersReducedMotion = (): boolean => {
  if (typeof globalThis.matchMedia === 'function') {
    return globalThis.matchMedia(REDUCED_MOTION_QUERY).matches;
  }
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(REDUCED_MOTION_QUERY).matches
    : false;
};

/** Whether a CSS media query holds now, and again whenever it changes. False where there is no window. */
export const useMediaQuery = (query: string): boolean => {
  const [holds, setHolds] = useState(() => matches(query));
  useEffect(() => {
    if (typeof globalThis.matchMedia !== 'function') {
      return undefined;
    }
    const list = globalThis.matchMedia(query);
    const onChange = (): void => setHolds(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return (): void => list.removeEventListener('change', onChange);
  }, [query]);
  return holds;
};
