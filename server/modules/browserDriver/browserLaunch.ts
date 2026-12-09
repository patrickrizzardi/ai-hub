import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Socket } from 'node:net';
import { Writable } from 'node:stream';
import {
  bwrapBinary,
  dropScratch,
  newScratch,
  REACH_SOCKET_INSIDE,
  REACH_SOCKET_NAME,
  sandboxArgs,
} from '../sandbox/bwrap';
import { RELAY_SCRIPT } from '../sandbox/egress';
import { describeInside } from './browserInside';
import { BROWSER_CDP_PORT, BROWSER_PROXY_PORT, BROWSER_STOP_GRACE_MS } from './limits';
import { startDriveProxy } from './proxy';
import type { DriveProxy } from './proxy';
import { dialReach } from './reach';
import type { DialApp } from './reach';

// cspell:words bwrap webrtc

/*
 * How the hub starts a drive's browser. In production it runs inside bubblewrap, with the recipe an
 * agent's process gets (sandbox/bwrap.ts): a user, PID, mount and network namespace of its own with
 * no capability, a read-only root, the kit's browser and fonts read-only, a scratch home and /tmp,
 * and an environment that is a short allowlist. It has no hub secret and no route to the hub's
 * network: the one way out is the relay's loopback port, which reaches the drive's proxy
 * (proxy.ts) on a unix socket, and the proxy dials only the session's sandbox. Chromium's own
 * sandbox needs a user namespace that a host's AppArmor may refuse a program with no AppArmor profile, so it
 * runs with `--no-sandbox` inside this bubblewrap and nowhere else: the argv builder below is the
 * only place that flag is written, and it is after the `--` that ends bubblewrap's own arguments.
 * The hub reaches the browser's DevTools port through the relay's reach socket (sandbox/relay.ts
 * --reach), the same way it reaches the agent's app. The browser is the hub's child, started with
 * --die-with-parent, so it ends with the hub; a launch that cannot start refuses with its cause.
 *
 * A launcher is the part a test replaces (kit.ts useBrowserEnvironmentForTests): there is no other
 * way to choose one, and nothing in the environment, a setting or a fallback picks a launcher that
 * runs the browser outside a sandbox.
 */

export interface KitBrowser {
  // the headless shell's program, and the folder of its install, bound read-only at its own path
  executable: string;
  installFolder: string;
  fontconfigFile: string;
}

export interface LaunchRequest {
  // the drive's folder in the hub's scratch, where the launch keeps what it needs
  folder: string;
  // how the drive's proxy reaches the app: the session's reach dial
  dial: DialApp;
}

export interface LaunchedBrowser {
  // a connection to the browser's DevTools protocol, however the launch gets there
  dialCdp: () => Promise<Socket>;
  // settles with a reason when the browser's process ends
  exited: Promise<string>;
  // what the launch can say about a browser that is not answering: how its process ended or that it
  // still runs, what runs and listens inside, how the DevTools dials went, its last output; may be
  // called at any time and never throws
  diagnose: () => string;
  // stops the browser and everything the launch started, and waits for it to be gone
  close: () => Promise<void>;
}

export type LaunchBrowser = (request: LaunchRequest) => Promise<LaunchedBrowser>;

const HOME_INSIDE = '/home/browser';
const OUTPUT_LINES_KEPT = 50;
const OUTPUT_CHARS_KEPT = 8000;

// The flags every Chromium of a drive gets: the DevTools port on the browser's own loopback and
// every request, loopback names included, sent to the proxy (the bypass list `<-loopback>` removes
// Chromium's default of connecting to loopback addresses directly, so a page's request to
// 127.0.0.1:9222 goes to the drive's proxy, which dials the agent's sandbox, and never to the
// browser's own DevTools port).
export const chromiumFlags = (proxyPort: number, cdpPort: number): Array<string> => [
  '--headless',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--disable-background-networking',
  '--hide-scrollbars',
  '--mute-audio',
  '--no-first-run',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  `--proxy-server=http://127.0.0.1:${proxyPort}`,
  '--proxy-bypass-list=<-loopback>',
  '--remote-debugging-address=127.0.0.1',
  `--remote-debugging-port=${cdpPort}`,
];

export interface ConfinedLaunch {
  kit: KitBrowser;
  // the drive's folders, as the hub sees them
  scratch: string;
  socketsDirectory: string;
  emptyDirectory: string;
  proxySocket: string;
}

// The whole argument list of the confined browser, bubblewrap's first, then the browser's after `--`.
export const confinedBrowserArgv = (launch: ConfinedLaunch): Array<string> => {
  const { kit, scratch, socketsDirectory, emptyDirectory, proxySocket } = launch;
  const sandbox = sandboxArgs({
    cwd: emptyDirectory,
    readOnly: true,
    network: {
      dir: socketsDirectory,
      relay: RELAY_SCRIPT,
      proxy: { port: BROWSER_PROXY_PORT, socket: proxySocket },
      services: [],
    },
    home: HOME_INSIDE,
    scratch,
    binds: [
      { path: kit.installFolder, readOnly: true },
      { path: dirname(kit.fontconfigFile), readOnly: true },
    ],
    command: kit.executable,
    reachSocket: REACH_SOCKET_INSIDE,
  });
  return [
    ...sandbox,
    ...chromiumFlags(BROWSER_PROXY_PORT, BROWSER_CDP_PORT),
    '--no-sandbox',
    `--user-data-dir=${HOME_INSIDE}/profile`,
    'about:blank',
  ];
};

// The last lines of what a stream wrote, as a function that reads them.
// The relay closes descriptor 3 once it has handed it on (the agent's token, relay.ts). The launch
// must give it a real one, as an agent's launch does: with 'ignore' there is no descriptor 3, the
// relay's own socket takes that number, and closing it ends the relay's listeners, so the proxy and
// the DevTools reach socket accept connections and never answer.
export const BROWSER_STDIO: Array<'ignore' | 'pipe'> = ['ignore', 'pipe', 'pipe', 'pipe'];

const tailOf = (stream: NodeJS.ReadableStream | null): (() => string) => {
  const kept = { text: '' };
  stream?.on('data', (chunk: Buffer) => {
    kept.text = (kept.text + chunk.toString()).split('\n').slice(-OUTPUT_LINES_KEPT).join('\n');
    if (kept.text.length > OUTPUT_CHARS_KEPT) kept.text = kept.text.slice(-OUTPUT_CHARS_KEPT);
  });
  return () => kept.text.trim();
};

interface DialRecord {
  tried: number;
  answered: number;
  lastError: string | null;
}

export interface BrowserSnapshot {
  pid: number | undefined;
  ended: string | null;
  dials: DialRecord;
  inside: { processes: string; listening: string };
  output: string;
}

// The text a failed launch gives as its cause: the facts, with none of them guessed.
export const diagnosisText = (snapshot: BrowserSnapshot): string => {
  const { pid, ended, dials, inside, output } = snapshot;
  const dialText =
    dials.tried === 0
      ? 'none made'
      : `${dials.tried} tried, ${dials.answered} answered${dials.lastError === null ? '' : `, last failure: ${dials.lastError}`}`;
  return [
    `Browser sandbox (bwrap pid ${pid ?? 'none'}): ${ended ?? 'still running'}`,
    `Processes inside: ${inside.processes}`,
    `TCP ports listening inside its network: ${inside.listening}`,
    `DevTools connections through the reach socket (port ${BROWSER_CDP_PORT}): ${dialText}`,
    `Last output of the browser (stderr and stdout, up to ${OUTPUT_LINES_KEPT} lines):`,
    output === '' ? '(none)' : output,
  ].join('\n');
};

export const waitForExit = async (child: ChildProcess, graceMs: number): Promise<void> => {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
  });
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
  await gone;
  clearTimeout(timer);
};

export const launchConfinedBrowser =
  (kit: KitBrowser): LaunchBrowser =>
  async ({ folder, dial }) => {
    const socketsDirectory = join(folder, 'net');
    const emptyDirectory = join(folder, 'cwd');
    await mkdir(socketsDirectory, { recursive: true });
    await mkdir(emptyDirectory, { recursive: true });
    const scratch = newScratch('browser-', folder);
    const proxySocket = join(socketsDirectory, 'proxy.sock');
    let proxy: DriveProxy | null = null;
    try {
      proxy = await startDriveProxy(dial, { kind: 'socket', path: proxySocket });
      const child = spawn(
        bwrapBinary(),
        confinedBrowserArgv({ kit, scratch, socketsDirectory, emptyDirectory, proxySocket }),
        {
          env: {
            PATH: '/usr/bin:/bin',
            HOME: HOME_INSIDE,
            TMPDIR: '/tmp',
            FONTCONFIG_FILE: kit.fontconfigFile,
          },
          stdio: BROWSER_STDIO,
        },
      );
      const [, , , handedOn] = child.stdio;
      if (handedOn instanceof Writable) {
        handedOn.on('error', () => undefined);
        handedOn.end();
      }
      const stderr = tailOf(child.stderr);
      const stdout = tailOf(child.stdout);
      const ending = { text: null as string | null };
      const exited = new Promise<string>((resolve) => {
        child.once('error', (error) => {
          ending.text = `could not start: ${error.message}`;
          resolve(`The browser's sandbox could not start: ${error.message}`);
        });
        child.once('exit', (code, signal) => {
          ending.text =
            signal === null ? `ended with exit code ${code ?? '?'}` : `ended by signal ${signal}`;
          resolve(`The browser's process ${ending.text}`);
        });
      });
      const reachSocket = join(scratch, 'tmp', REACH_SOCKET_NAME);
      const dials: DialRecord = { tried: 0, answered: 0, lastError: null };
      const startedProxy = proxy;
      return {
        dialCdp: async () => {
          dials.tried += 1;
          try {
            const socket = await dialReach(reachSocket, BROWSER_CDP_PORT);
            dials.answered += 1;
            return socket;
          } catch (error) {
            dials.lastError = error instanceof Error ? error.message : String(error);
            throw error;
          }
        },
        exited,
        diagnose: () => {
          try {
            const { pid } = child;
            return diagnosisText({
              pid,
              ended: ending.text,
              dials,
              inside:
                pid === undefined || ending.text !== null
                  ? { processes: 'none (the sandbox is not running)', listening: 'unknown' }
                  : describeInside(pid, BROWSER_CDP_PORT),
              output: [stderr(), stdout()].filter((part) => part !== '').join('\n'),
            });
          } catch (error) {
            return `The browser could not be examined: ${error instanceof Error ? error.message : String(error)}`;
          }
        },
        close: async () => {
          await waitForExit(child, BROWSER_STOP_GRACE_MS);
          await startedProxy.close().catch(() => undefined);
          dropScratch(scratch);
        },
      };
    } catch (error) {
      await proxy?.close().catch(() => undefined);
      dropScratch(scratch);
      throw error;
    }
  };

const confined = new WeakSet<LaunchBrowser>();

// The launcher the installed kit gives a drive; isConfinedLauncher is how a test tells it from one
// it injected.
export const confinedLauncher = (kit: KitBrowser): LaunchBrowser => {
  const launcher = launchConfinedBrowser(kit);
  confined.add(launcher);
  return launcher;
};

export const isConfinedLauncher = (launcher: LaunchBrowser): boolean => confined.has(launcher);
