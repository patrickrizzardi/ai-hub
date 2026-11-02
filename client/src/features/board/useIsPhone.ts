import { useEffect, useState } from 'react';

/** A phone-width window: the board shows one group at a time and opens a card as a bottom sheet. */
const query = '(max-width: 760px)';

const matches = (): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(query).matches;

export const useIsPhone = (): boolean => {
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
