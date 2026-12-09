import { describe, expect, test } from 'bun:test';
import type { Browser, BrowserType } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RELAY_SCRIPT } from '../sandbox/egress';
import { dialReach } from './reach';
import {
  BROWSER_STDIO,
  confinedBrowserArgv,
  diagnosisText,
  isConfinedLauncher,
  waitForExit,
} from './browserLaunch';
import { describeInside, listeningPorts } from './browserInside';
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

describe('the cause a browser that does not answer gives', () => {
  // Bug caught: a launch that fails with only "socket hang up", so nobody can tell a browser that
  // died from one that runs and listens on no DevTools port (the Dell's first run of the confined
  // launch). The listening ports come from the table the kernel writes for the namespace.
  test('reads the listening ports of a network table and says whether the DevTools port is among them', () => {
    const table = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid',
      '   0: 0100007F:2406 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000',
      '   1: 0100007F:0C38 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000',
      '   2: 0100007F:C350 0100007F:2406 01 00000000:00000000 00:00000000 00000000  1000',
    ].join('\n');
    expect(listeningPorts(table)).toEqual([9222, 3128]);
    const spawned = Bun.spawn(['sleep', '5']);
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
    try {
      const report = describeInside(process.pid, server.port ?? 0);
      expect(report.processes).toContain('sleep(');
      expect(report.listening).toContain(`DevTools port ${server.port} IS listening`);
      expect(describeInside(process.pid, 1).listening).toContain('is NOT listening');
    } finally {
      void server.stop(true);
      spawned.kill();
    }
  });

  test('puts how the sandbox ended, the dials and the last output in one text', () => {
    const text = diagnosisText({
      pid: 77,
      ended: 'ended with exit code 1',
      dials: {
        tried: 3,
        answered: 0,
        lastError: 'Nothing listens on port 9222 inside the sandbox',
      },
      inside: { processes: 'none', listening: 'unknown' },
      output: 'FATAL: no usable sandbox',
    });
    for (const part of [
      'bwrap pid 77): ended with exit code 1',
      '3 tried, 0 answered, last failure: Nothing listens on port 9222',
      'FATAL: no usable sandbox',
    ]) {
      expect(text).toContain(part);
    }
  });
});

describe('the relay of the browser launch', () => {
  // Bug caught: the browser's relay started with no descriptor 3, so its own socket took that number
  // and its closing of "the token" ended its listeners: the DevTools reach socket accepted the hub
  // and never answered, and every drive failed with "socket hang up" (the Dell's confined launch).
  test('answers the hub through the reach socket when started the way the launch starts it', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'browser-stdio-'));
    const reach = join(directory, 'reach.sock');
    const app = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('app') });
    const relay = spawn(
      process.execPath,
      [
        '--no-env-file',
        '--config=/dev/null',
        RELAY_SCRIPT,
        directory,
        `--reach=${reach}`,
        `${app.port === undefined ? 0 : app.port + 1}=${join(directory, 'proxy.sock')}`,
        '--',
        '/usr/bin/sleep',
        '30',
      ],
      { stdio: BROWSER_STDIO },
    );
    try {
      await Bun.sleep(1000);
      const socket = await dialReach(reach, app.port ?? 0);
      socket.destroy();
    } finally {
      relay.kill('SIGKILL');
      void app.stop(true);
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('closing a browser whose process never started', () => {
  test('High: a drive start hung forever when bwrap could not be spawned, because no exit event follows a failed spawn', async () => {
    const child = spawn('/nonexistent/bwrap', [], { stdio: BROWSER_STDIO });
    child.once('error', () => undefined);
    await waitForExit(child, 100);
    expect(child.pid).toBeUndefined();
  });
});
