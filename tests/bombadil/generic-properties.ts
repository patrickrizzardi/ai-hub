import { always, eventually, now } from '@antithesishq/bombadil';
import {
  failedHttpRequests,
  loadingIndicatorShown,
  pageIsBlank,
  pageOverflowsHorizontally,
  unnamedButtons,
} from './page-facts.ts';

const BLANK_PAGE_GRACE_SECONDS = 5;
const LOADING_GRACE_SECONDS = 10;

export const noBlankPage = always(
  now(() => pageIsBlank.current).implies(
    eventually(() => !pageIsBlank.current).within(BLANK_PAGE_GRACE_SECONDS, 'seconds'),
  ),
);

export const loadingEventuallyEnds = always(
  now(() => loadingIndicatorShown.current).implies(
    eventually(() => !loadingIndicatorShown.current).within(LOADING_GRACE_SECONDS, 'seconds'),
  ),
);

export const noHorizontalOverflow = always(() => !pageOverflowsHorizontally.current);

export const everyButtonHasAName = always(() => unnamedButtons.current.length === 0);

export const noFailedHttpRequests = always(() => failedHttpRequests.current.length === 0);
