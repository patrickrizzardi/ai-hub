import { useSearchParams } from 'react-router';

import { BELOW_DESKTOP_QUERY, useMediaQuery } from '@/lib/useMediaQuery';

import { useVisibleHeight } from './useVisibleHeight';

export const usePhoneNavigation = (
  drafting: boolean,
  talking: boolean,
): {
  readonly phone: boolean;
  readonly phoneList: boolean;
  readonly leaveSession: () => void;
} => {
  const [params, setParams] = useSearchParams();
  const phone = useMediaQuery(BELOW_DESKTOP_QUERY);
  useVisibleHeight(phone);
  const phoneList = phone && !drafting && params.get('id') === null && !talking;
  const leaveSession = (): void =>
    setParams((held) => {
      const next = new URLSearchParams(held);
      next.delete('id');
      return next;
    });
  return { phone, phoneList, leaveSession };
};

export const phoneRegionLabel = (phoneList: boolean, drafting: boolean): string => {
  if (phoneList) {
    return 'Sessions';
  }
  return drafting ? 'New session' : 'Conversation';
};
