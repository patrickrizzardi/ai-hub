import type { Page } from 'playwright-core';
import { routeOf } from './driveUrl';
import { SNAPSHOT_MAX_CHARS } from './limits';

export const routeOfPage = (page: Page): string => routeOf(page.url()) ?? page.url();

export const snapshotOfPage = async (page: Page): Promise<string> => {
  const text = await page.ariaSnapshot();
  const shown =
    text.length <= SNAPSHOT_MAX_CHARS
      ? text
      : `${text.slice(0, SNAPSHOT_MAX_CHARS)}\n[snapshot cut at ${SNAPSHOT_MAX_CHARS} of ${text.length} characters]`;
  return `Page ${routeOfPage(page)}\n${shown}`;
};
