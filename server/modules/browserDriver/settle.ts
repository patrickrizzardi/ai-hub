import type { Page } from 'playwright-core';
import { SETTLE_DOM_MAX_MS, SETTLE_DOM_QUIET_MS, SETTLE_MAX_MS, SETTLE_QUIET_MS } from './limits';

const sleep = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const domQuietScript = (quietMs: number, maxMs: number): string => `
  new Promise((resolve) => {
    let quietTimer = 0;
    const finish = () => {
      observer.disconnect();
      clearTimeout(quietTimer);
      clearTimeout(maxTimer);
      resolve(undefined);
    };
    const observer = new MutationObserver(() => {
      clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, ${quietMs});
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    quietTimer = setTimeout(finish, ${quietMs});
    const maxTimer = setTimeout(finish, ${maxMs});
  })
`;

const waitForDomQuiet = async (page: Page): Promise<void> => {
  await page.evaluate(domQuietScript(SETTLE_DOM_QUIET_MS, SETTLE_DOM_MAX_MS));
};

export const settlePage = async (page: Page): Promise<void> => {
  const deadline = Date.now() + SETTLE_MAX_MS;
  let last = page.url();
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    await sleep(50);
    const now = page.url();
    if (now !== last) {
      last = now;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= SETTLE_QUIET_MS) break;
  }
  await waitForDomQuiet(page).catch(() => undefined);
};
