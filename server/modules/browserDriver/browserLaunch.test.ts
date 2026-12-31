import { describe, expect, test } from 'bun:test';
import type { Browser, BrowserType } from 'playwright-core';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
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
import { until } from '../../test/polling';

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
  test('High: writes --no-sandbox once, after the -- that ends bubblewrap, in a launch with no shared network', () => {
    expect(firstSeparator).toBeGreaterThan(0);
    expect(argv.filter((argument) => argument === '--no-sandbox')).toHaveLength(1);
    expect(argv.indexOf('--no-sandbox')).toBeGreaterThan(firstSeparator);
    expect(argv).toContain('--unshare-all');
    expect(argv).toContain('--die-with-parent');
    expect(argv).not.toContain('--share-net');
  });

  test('High: sends loopback to the proxy so a page cannot reach the DevTools port, and allows no DevTools origin', () => {
    const browserFlags = argv.slice(firstSeparator + 1);
    expect(browserFlags).toContain('--proxy-bypass-list=<-loopback>');
    expect(browserFlags).toContain(`--proxy-server=http://127.0.0.1:${BROWSER_PROXY_PORT}`);
    expect(browserFlags).toContain(`--remote-debugging-port=${BROWSER_CDP_PORT}`);
    expect(browserFlags).toContain('--remote-debugging-address=127.0.0.1');
    expect(argv.some((argument) => argument.startsWith('--remote-allow-origins'))).toBe(false);
  });

  test('High: binds only the kit, its fonts, the sockets and its own scratch, and of the hub only the relay script, wherever the hub lives', () => {
    const bound = argv.flatMap((argument, index) =>
      argument === '--ro-bind' || argument === '--bind' ? [argv[index + 1] ?? ''] : [],
    );
    const hubRoot = resolve(import.meta.dir, '..', '..', '..');
    const hubPaths = bound.filter(
      (path) =>
        path === hubRoot ||
        path.startsWith(`${hubRoot}${sep}`) ||
        path.startsWith('/app') ||
        path.startsWith('/workspaces'),
    );
    expect(hubPaths.filter((path) => path !== RELAY_SCRIPT)).toEqual([]);
    expect(bound).toContain('/toolchains/playwright/1.65.0/browsers/chromium_headless_shell-1254');
    expect(bound).toContain('/toolchains/playwright/1.65.0/fonts');
  });
});

describe('the installed kit environment', () => {
  test('High: launches the browser through the confined launcher, never one a test injects', () => {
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
  test('Low: reads the listening ports of a network table, so a launch that fails can say whether the DevTools port is among them', () => {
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

  test('Low: puts how the sandbox ended, the dials and the last output in the failure text, not only "socket hang up"', () => {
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
  test("High: the relay started with the launch's stdio answers the hub through the reach socket (descriptor 3 must be a real one)", async () => {
    const directory = mkdtempSync(join(tmpdir(), 'browser-stdio-'));
    const reach = join(directory, 'reach.sock');
    const app = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('app') });
    const relayReady = join(directory, 'relay-ready');
    const relay = spawn(
      process.execPath,
      [
        '--no-env-file',
        '--config=/dev/null',
        RELAY_SCRIPT,
        directory,
        `--reach=${reach}`,
        `0=${join(directory, 'proxy.sock')}`,
        '--',
        '/bin/sh',
        '-c',
        'touch "$0"; exec /usr/bin/sleep 30',
        relayReady,
      ],
      { stdio: BROWSER_STDIO },
    );
    let relayExit: string | null = null;
    relay.once('exit', (code, signal) => {
      relayExit = `code ${String(code)}, signal ${String(signal)}`;
    });
    try {
      await until(
        () => {
          if (existsSync(relayReady)) return true;
          if (relayExit !== null)
            throw new Error(`the relay exited before it was ready: ${relayExit}`);
          return false;
        },
        { unlimited: true, intervalMs: 20 },
      );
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
