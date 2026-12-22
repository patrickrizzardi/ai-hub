import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserType, Page } from 'playwright-core';
import { GlidingCursor } from './glidingCursor';

const BROWSERS = Bun.env['BROWSER_DRIVER_TEST_BROWSERS'] ?? '';
const CORE = Bun.env['BROWSER_DRIVER_TEST_CORE'] ?? '';
const realBrowser = existsSync(BROWSERS) && existsSync(CORE);

const PAGE = `<!doctype html><html lang="en"><body style="margin:0">
  <h1>Form</h1>
  <label>Name <input id="name"></label>
  <button id="send" style="margin-top:300px">Send</button>
  <script>
    window.seen = [];
    for (const type of ['focusin', 'focusout', 'mouseover', 'pointerover', 'click']) {
      window.addEventListener(type, (event) => window.seen.push(type + ':' + (event.target.id || event.target.nodeName)), true);
    }
  </script></body></html>`;

interface PageFacts {
  layout: string;
  focused: string;
  seen: Array<string>;
  accessibleText: string;
}

const FACTS_EXPRESSION = `({
  layout: JSON.stringify([
    document.documentElement.scrollWidth,
    document.documentElement.scrollHeight,
    document.getElementById('send').getBoundingClientRect().toJSON(),
  ]),
  focused: document.activeElement.nodeName,
  seen: window.seen,
})`;

const factsOf = async (page: Page): Promise<PageFacts> => ({
  ...((await page.evaluate(FACTS_EXPRESSION)) as Omit<PageFacts, 'accessibleText'>),
  accessibleText: await page.locator('body').ariaSnapshot(),
});

describe('the gliding proof cursor', () => {
  let browser: Browser | null = null;

  beforeAll(async () => {
    if (!realBrowser) return;
    const core = (await import(CORE)) as { chromium: BrowserType<Browser> };
    const shell = readdirSync(BROWSERS).find((name) => name.startsWith('chromium_headless_shell-'));
    browser = await core.chromium.launch({
      executablePath: join(
        BROWSERS,
        shell ?? 'missing',
        'chrome-headless-shell-linux64',
        'chrome-headless-shell',
      ),
      args: ['--no-sandbox'],
    });
  });

  afterAll(async () => {
    await browser?.close();
  });

  test.skipIf(!realBrowser)(
    'Medium: a drawn cursor takes no click, focus, event or layout from the app, and follows a navigation',
    async () => {
      const page = await (await (browser as Browser).newContext()).newPage();
      await page.setContent(PAGE);
      const before = await factsOf(page);
      const cursor = await GlidingCursor.install(page);
      await cursor.glideTo(page.locator('#name'));
      await cursor.glideTo(page.locator('#send'));
      expect(await factsOf(page)).toEqual(before);
      await page.locator('#send').click();
      expect((await factsOf(page)).seen).toContain('click:send');
      await page.route('**/next', async (route) =>
        route.fulfill({ contentType: 'text/html', body: PAGE }),
      );
      await page.goto('http://localhost/next');
      expect(await page.evaluate("'__hubProofCursor' in window")).toBe(true);
    },
  );
});
