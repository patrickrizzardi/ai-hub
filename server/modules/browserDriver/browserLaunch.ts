import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Socket } from 'node:net';
import { Writable } from 'node:stream';
import {
  dropScratch,
  lowPriorityBwrap,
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
import type { HostEntry } from './hostEntry';
import { hubOutsideAccess } from './outsideConnect';

// cspell:words bwrap webrtc

export interface KitBrowser {
  executable: string;
  installFolder: string;
  fontconfigFile: string;
}

export interface LaunchRequest {
  folder: string;
  dial: DialApp;
  allowedHosts: () => Promise<ReadonlyArray<HostEntry>>;
}

export interface LaunchedBrowser {
  dialCdp: () => Promise<Socket>;
  exited: Promise<string>;
  diagnose: () => string;
  close: () => Promise<void>;
}

export type LaunchBrowser = (request: LaunchRequest) => Promise<LaunchedBrowser>;

const HOME_INSIDE = '/home/browser';
const OUTPUT_LINES_KEPT = 50;
const OUTPUT_CHARS_KEPT = 8000;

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
  scratch: string;
  socketsDirectory: string;
  emptyDirectory: string;
  proxySocket: string;
}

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
  async ({ folder, dial, allowedHosts }) => {
    const socketsDirectory = join(folder, 'net');
    const emptyDirectory = join(folder, 'cwd');
    await mkdir(socketsDirectory, { recursive: true });
    await mkdir(emptyDirectory, { recursive: true });
    const scratch = newScratch('browser-', folder);
    const proxySocket = join(socketsDirectory, 'proxy.sock');
    let proxy: DriveProxy | null = null;
    try {
      proxy = await startDriveProxy(
        dial,
        { kind: 'socket', path: proxySocket },
        hubOutsideAccess(allowedHosts),
      );
      const lowPriority = lowPriorityBwrap();
      const child = spawn(
        lowPriority.file,
        [
          ...lowPriority.leading,
          ...confinedBrowserArgv({ kit, scratch, socketsDirectory, emptyDirectory, proxySocket }),
        ],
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

export const confinedLauncher = (kit: KitBrowser): LaunchBrowser => {
  const launcher = launchConfinedBrowser(kit);
  confined.add(launcher);
  return launcher;
};

export const isConfinedLauncher = (launcher: LaunchBrowser): boolean => confined.has(launcher);
