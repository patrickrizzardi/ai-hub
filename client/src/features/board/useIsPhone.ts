import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';

/** A phone-width window: the board shows one group at a time and opens a card as a bottom sheet. */
export const useIsPhone = (): boolean => useMediaQuery(PHONE_QUERY);
