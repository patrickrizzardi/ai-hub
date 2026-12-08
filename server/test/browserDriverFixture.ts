import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import type { LaunchBrowser } from '../modules/browserDriver/browserLaunch';
import { chromiumFlags } from '../modules/browserDriver/browserLaunch';
import { startDriveProxy } from '../modules/browserDriver/proxy';
import type { Harness } from './harness';

/*
 * The fixture the browser driver's real-browser tests share (browser-driver.test.ts,
 * browser-tools.test.ts): a small app on 127.0.0.1 that stands in for the one an agent boots in its
 * sandbox, a direct dial in place of the relay's reach, and a kit whose Chromium runs without its own
 * sandbox (the test host has no namespaces; see directLauncher). BROWSER_DRIVER_TEST_BROWSERS names the kit's
 * PLAYWRIGHT_BROWSERS_PATH, with ffmpeg in it, and BROWSER_DRIVER_TEST_CORE its core/index.mjs;
 * without both, realBrowser is false and the real-browser tests are skipped.
 */

const BROWSERS = Bun.env['BROWSER_DRIVER_TEST_BROWSERS'] ?? '';
const CORE = Bun.env['BROWSER_DRIVER_TEST_CORE'] ?? '';

export const realBrowser = existsSync(BROWSERS) && existsSync(CORE);

export const HEAD_SHA = 'abc1234def5678abc1234def5678abc1234def56';

const APP_PAGES: Record<string, string> = {
  '/': `<title>Home</title><h1>Welcome</h1><a href="/about" id="go">Open the about page</a>
        <button onclick="history.pushState({}, '', '/pushed')">Push a route</button>`,
  '/about': '<title>About</title><h1>About page</h1><label>Your name <input name="who"></label>',
  '/start': '<title>Start</title><script>location.replace("/landed")</script>',
  '/landed': '<title>Landed</title><h1>Landed after a redirect</h1>',
  '/twins': '<button>Twin</button><button>Twin</button>',
};

export interface DriverOwner {
  userId: number;
  sessionId: string;
  projectId: number | null;
}

export interface DriverFixture {
  appOrigin: string;
  userId: number;
  projectId: number;
  newOwner: () => Promise<DriverOwner & { projectId: number }>;
  stop: () => Promise<void>;
}

const dialDirect = async (port: number): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });

const freePort = async (): Promise<number> => {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port ?? 0;
  await probe.stop(true);
  return port;
};

const KIT_FONTS = '/toolchains/playwright/1.65.0/fonts/fonts.conf';

// A launcher for a test: the kit's browser run in the test's own process tree, with its own sandbox
// off, since the test host has no namespaces. The proxy is on the host's loopback. Production never
// has this: the environment only ever gets it from useBrowserEnvironmentForTests.
export const directLauncher =
  (): LaunchBrowser =>
  async ({ folder, dial }) => {
    const shell = readdirSync(BROWSERS).find((name) => name.startsWith('chromium_headless_shell-'));
    const executable = join(
      BROWSERS,
      shell ?? 'missing',
      'chrome-headless-shell-linux64',
      'chrome-headless-shell',
    );
    const proxy = await startDriveProxy(dial, { kind: 'loopback' });
    const cdpPort = await freePort();
    const child = spawn(
      executable,
      [
        ...chromiumFlags(proxy.port ?? 0, cdpPort),
        '--no-sandbox',
        `--user-data-dir=${join(folder, 'profile')}`,
        'about:blank',
      ],
      {
        env: { PATH: '/usr/bin:/bin', HOME: folder, FONTCONFIG_FILE: KIT_FONTS },
        stdio: 'ignore',
      },
    );
    const exited = new Promise<string>((resolve) => {
      child.once('error', (error) => resolve(`The test browser could not start: ${error.message}`));
      child.once('exit', (code) => resolve(`The test browser ended (${code})`));
    });
    return {
      dialCdp: async () => dialDirect(cdpPort),
      exited,
      diagnose: () => 'the test browser, outside a sandbox',
      close: async () => {
        child.kill('SIGKILL');
        await proxy.close();
      },
    };
  };

export const startDriverFixture = async (h: Harness): Promise<DriverFixture> => {
  Bun.env['PROOF_DATA_ROOT'] = `${Bun.env['TMPDIR'] ?? '/tmp'}/browser-driver-proof-${process.pid}`;
  const userId = await h.newUser();
  const projectId = await h.newProject(userId, 'Driver project');
  const app = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request): Response => {
      const page = APP_PAGES[new URL(request.url).pathname];
      return page === undefined
        ? new Response('not found', { status: 404 })
        : new Response(`<!doctype html><html lang="en"><body>${page}</body></html>`, {
            headers: { 'content-type': 'text/html' },
          });
    },
  });
  const reach = await import('../modules/browserDriver/reach');
  reach.useReachForTests(
    () =>
      async (port: number): Promise<Socket> =>
        dialDirect(port === 80 ? (app.port ?? 0) : port),
  );
  if (realBrowser) {
    Bun.env['PLAYWRIGHT_BROWSERS_PATH'] = BROWSERS;
    const core = (await import(CORE)) as { chromium: never };
    const kit = await import('../modules/browserDriver/kit');
    kit.useBrowserEnvironmentForTests({ chromium: core.chromium, launchBrowser: directLauncher() });
  }
  return {
    appOrigin: `http://localhost:${app.port}`,
    userId,
    projectId,
    newOwner: async () => {
      const { default: Session } = await import('../database/models/Session');
      const sessionId = crypto.randomUUID();
      await Session.create({
        id: sessionId,
        accountId: await h.newAccount(userId),
        userId,
        agentId: null,
        projectId,
        noProject: false,
      });
      return { userId, sessionId, projectId };
    },
    stop: async () => {
      const drives = await import('../modules/browserDriver/drives');
      await drives.endAllDrives('testEnded');
      await app.stop(true);
    },
  };
};
