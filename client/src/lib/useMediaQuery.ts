import { useEffect, useState } from 'react';

const matches = (query: string): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(query).matches;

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
