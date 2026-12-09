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
  // Bug caught: a second confined browser that was refused because its first DevTools attempt came
  // while bubblewrap was still setting up (no reach socket yet): the proof script's frame reader
  // tried once and failed, and any caller that tries once would fail every drive the same way.
  test('keeps trying while a browser that was just started makes its DevTools socket', async () => {
    const { chromium, attempts } = browserAfter(3);
    const browser = await connectWhenReady(
      chromium,
      'http://127.0.0.1:1',
      new Promise(() => undefined),
    );
    expect(browser).toEqual({ fake: 'browser' } as unknown as Browser);
    expect(attempts()).toBe(4);
  });

  // Bug caught: a browser whose process has ended being waited for until the deadline.
  test('stops with the reason as soon as the browser process has ended', async () => {
    const { chromium } = browserAfter(Number.POSITIVE_INFINITY);
    await expect(
      connectWhenReady(
        chromium,
        'http://127.0.0.1:1',
        Promise.resolve("The browser's process ended with exit code 1"),
      ),
    ).rejects.toThrow("The browser's process ended with exit code 1");
  });

  // Bug caught: an endless wait for a browser that never answers.
  test('gives up with the last failure at the deadline', async () => {
    const { chromium } = browserAfter(Number.POSITIVE_INFINITY);
    await expect(
      connectWhenReady(chromium, 'http://127.0.0.1:1', new Promise(() => undefined), 500),
    ).rejects.toThrow('socket hang up (ECONNRESET)');
  });
});
