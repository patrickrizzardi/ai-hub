import { useMediaQuery } from '@/lib/useMediaQuery';

/** A phone-width window: the board shows one group at a time and opens a card as a bottom sheet. */
const query = '(max-width: 760px)';

export const useIsPhone = (): boolean => useMediaQuery(query);
