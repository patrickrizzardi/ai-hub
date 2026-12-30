import { useMediaQuery } from '@/lib/useMediaQuery';

/**
 * The Plan tab's phone width (docs/mockups/plan-page-focus.html draws it at 720px): the tree fills
 * the page and the picked item opens as a sheet over it.
 */
const query = '(max-width: 720px)';

export const usePhoneWidth = (): boolean => useMediaQuery(query);
