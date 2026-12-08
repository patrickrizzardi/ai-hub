import { describe, expect, test } from 'bun:test';
import type { Browser, BrowserType } from 'playwright-core';
import { confinedBrowserArgv, isConfinedLauncher } from './browserLaunch';
import type { LaunchBrowser } from './browserLaunch';
import { BROWSER_CDP_PORT, BROWSER_PROXY_PORT } from './limits';
import { environmentOfKit } from './kit';

/*
 * How a drive's browser is started (browserLaunch.ts, kit.ts), High tier: this decides whether a
 * browser that runs without Chromium's own sandbox is ever outside a bubblewrap, and whether a page
 * can reach the browser's own DevTools port. The real launch is proven by
 * scripts/browser-drive-proof.ts on a host with real bubblewrap; these are the parts that need none.
 */

const argv = confinedBrowserArgv({
  kit: {
    executable:
      '/toolchains/playwright/1.65.0/browsers/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell',
    installFolder: '/toolchains/playwright/1.65.0/browsers/chromium_headless_shell-1254',
    fontconfigFile: '/toolchains/playwright/1.65.0/fonts/fonts.conf',
  },
  scratch: '/tmp/drive/browser-x',
  socketsDirectory: '/tmp/drive/net',
  emptyDirectory: '/tmp/drive/cwd',
  proxySocket: '/tmp/drive/net/proxy.sock',
});
const firstSeparator = argv.indexOf('--');

describe('confinedBrowserArgv', () => {
  // Bug caught: the flag that turns off Chromium's own sandbox written where the hub itself would
  // run it, or more than once, or in a launch with no namespaces of its own.
  test('writes --no-sandbox once, after the -- that ends bubblewrap, in a launch with no shared network', () => {
    expect(firstSeparator).toBeGreaterThan(0);
    expect(argv.filter((argument) => argument === '--no-sandbox')).toHaveLength(1);
    expect(argv.indexOf('--no-sandbox')).toBeGreaterThan(firstSeparator);
    expect(argv).toContain('--unshare-all');
    expect(argv).toContain('--die-with-parent');
    expect(argv).not.toContain('--share-net');
  });

  // Bug caught: Chromium connecting to loopback addresses directly, so a page's request to
  // 127.0.0.1:9222 reaches the browser's own DevTools port instead of the drive's proxy.
  test('sends loopback to the proxy and lets no page script open a DevTools socket', () => {
    const browserFlags = argv.slice(firstSeparator + 1);
    expect(browserFlags).toContain('--proxy-bypass-list=<-loopback>');
    expect(browserFlags).toContain(`--proxy-server=http://127.0.0.1:${BROWSER_PROXY_PORT}`);
    expect(browserFlags).toContain(`--remote-debugging-port=${BROWSER_CDP_PORT}`);
    expect(browserFlags).toContain('--remote-debugging-address=127.0.0.1');
    expect(argv.some((argument) => argument.startsWith('--remote-allow-origins'))).toBe(false);
  });

  // Bug caught: a hub path (its tree, its secrets, its sockets) bound into the browser's sandbox.
  test('binds only the kit, its fonts, the sockets and its own scratch', () => {
    const bound = argv.flatMap((argument, index) =>
      argument === '--ro-bind' || argument === '--bind' ? [argv[index + 1] ?? ''] : [],
    );
    expect(
      bound.filter((path) => path.startsWith('/app') || path.startsWith('/workspaces')),
    ).toEqual([]);
    expect(bound).toContain('/toolchains/playwright/1.65.0/browsers/chromium_headless_shell-1254');
    expect(bound).toContain('/toolchains/playwright/1.65.0/fonts');
  });
});

describe('the installed kit environment', () => {
  // Bug caught: a production environment whose launcher is not the confined one, so a drive's
  // browser ran in the hub's own process tree.
  test('launches the browser through the confined launcher, never one a test injects', () => {
    const environment = environmentOfKit(
      '/toolchains/playwright/1.65.0',
      '1254',
      {} as BrowserType<Browser>,
    );
    expect(isConfinedLauncher(environment.launchBrowser)).toBe(true);
    const injected: LaunchBrowser = async () => {
      throw new Error('a test launcher');
    };
    expect(isConfinedLauncher(injected)).toBe(false);
  });
});
