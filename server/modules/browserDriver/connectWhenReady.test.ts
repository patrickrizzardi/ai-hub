import { describe, expect, test } from 'bun:test';
import type { Browser, BrowserType } from 'playwright-core';
import { connectWhenReady } from './connectWhenReady';

const browserAfter = (failures: number): { chromium: BrowserType; attempts: () => number } => {
  const counted = { attempts: 0 };
  const chromium = {
    connectOverCDP: async (): Promise<Browser> => {
      counted.attempts += 1;
      if (counted.attempts <= failures) throw new Error('socket hang up (ECONNRESET)');
      return { fake: 'browser' } as unknown as Browser;
    },
  } as unknown as BrowserType;
  return { chromium, attempts: () => counted.attempts };
};

describe('connectWhenReady', () => {
  test('High: keeps trying while a browser that was just started makes its DevTools socket', async () => {
    const { chromium, attempts } = browserAfter(3);
    const browser = await connectWhenReady(
      chromium,
      'http://127.0.0.1:1',
      new Promise(() => undefined),
    );
    expect(browser).toEqual({ fake: 'browser' } as unknown as Browser);
    expect(attempts()).toBe(4);
  });

  test('Medium: stops with the reason as soon as the browser process has ended, not at the deadline', async () => {
    const { chromium } = browserAfter(Number.POSITIVE_INFINITY);
    await expect(
      connectWhenReady(
        chromium,
        'http://127.0.0.1:1',
        Promise.resolve("The browser's process ended with exit code 1"),
      ),
    ).rejects.toThrow("The browser's process ended with exit code 1");
  });

  test('Medium: gives up with the last failure at the deadline instead of waiting for ever', async () => {
    const { chromium } = browserAfter(Number.POSITIVE_INFINITY);
    await expect(
      connectWhenReady(chromium, 'http://127.0.0.1:1', new Promise(() => undefined), 500),
    ).rejects.toThrow('socket hang up (ECONNRESET)');
  });
});
