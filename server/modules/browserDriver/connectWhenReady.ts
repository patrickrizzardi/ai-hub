import type { Browser, BrowserType } from 'playwright-core';
import { BROWSER_START_MS, SETTLE_MAX_MS } from './limits';
import { messageOf } from './result';

const RETRY_PAUSE_MS = 200;

const sleep = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export const connectWhenReady = async (
  chromium: BrowserType,
  url: string,
  exited: Promise<string>,
  startMs: number = BROWSER_START_MS,
): Promise<Browser> => {
  const ended = { reason: null as string | null };
  exited.then(
    (reason) => {
      ended.reason = reason;
    },
    () => undefined,
  );
  const deadline = Date.now() + startMs;
  let lastError = 'it never answered';
  while (Date.now() < deadline) {
    if (ended.reason !== null) throw new Error(ended.reason);
    try {
      return await chromium.connectOverCDP(url, { timeout: SETTLE_MAX_MS });
    } catch (error) {
      lastError = messageOf(error);
      await sleep(RETRY_PAUSE_MS);
    }
  }
  throw new Error(`The browser did not answer within ${startMs / 1000} seconds: ${lastError}`);
};
