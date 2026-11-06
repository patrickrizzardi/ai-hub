import { useEffect, useState } from 'react';

/**
 * The Plan tab's phone width (docs/mockups/plan-page-focus.html draws it at 720px): the tree fills
 * the page and the picked item opens as a sheet over it.
 */
const query = '(max-width: 720px)';

const matches = (): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(query).matches;

export const usePhoneWidth = (): boolean => {
  const [phone, setPhone] = useState(matches);
  useEffect(() => {
    if (typeof globalThis.matchMedia !== 'function') {
      return undefined;
    }
    const list = globalThis.matchMedia(query);
    const onChange = (): void => setPhone(list.matches);
    list.addEventListener('change', onChange);
    return (): void => list.removeEventListener('change', onChange);
  }, []);
  return phone;
};
