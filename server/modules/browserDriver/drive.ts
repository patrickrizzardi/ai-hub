import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext, Locator, Page } from 'playwright-core';
import {
  FRAME_LABEL_MAX,
  PROOF_SCREENSHOT_MAX_BYTES,
  PROOF_VIDEO_MAX_BYTES,
} from '../../../shared/validation/Artifact';
import { recordProof } from '../artifacts/proof/record';
import type { RecordProofInput } from '../artifacts/proof/record';
import { appendRoute, finishDrive } from './driveLog';
import {
  ACTION_TIMEOUT_MS,
  BROWSER_START_MS,
  MAX_SCREENSHOT_BYTES_PER_DRIVE,
  MAX_SCREENSHOTS_PER_DRIVE,
  NAVIGATION_TIMEOUT_MS,
  SETTLE_MAX_MS,
  SETTLE_QUIET_MS,
  SNAPSHOT_MAX_CHARS,
  VIEWPORT,
} from './limits';
import type { BrowserEnvironment } from './kit';
import { startCdpForwarder } from './cdpForwarder';
import type { CdpForwarder } from './cdpForwarder';
import type { LaunchedBrowser } from './browserLaunch';
import type { DialApp } from './reach';
import { driveOk, driveRefused, messageOf } from './result';
import type { DriveResult } from './result';
import type { DriveRole } from './roles';

/*
 * One drive: one headless Chromium with one tab, started by the hub inside its own bubblewrap
 * (browserLaunch.ts) behind a proxy that reaches only the session's sandbox loopback (proxy.ts,
 * reach.ts), and driven over the DevTools protocol, recording its own video. The agent's calls (navigate, snapshot, click, type, screenshot) run one at a time. Nothing
 * the agent says is the record: the routes come from the browser's own navigation events, the video
 * from the browser's recorder, the screenshots from the hub's own capture, and finalise stores them
 * through the proof recorder (artifacts/proof/record.ts) and closes the row in the drive log, from
 * whatever ended the drive (the agent's end call, an idle or length limit, the run's end, a browser
 * crash, the hub stopping). A drive keeps no state of the agent's run, so finalising never needs the
 * sandbox.
 */

export interface DriveOwner {
  userId: number;
  sessionId: string;
  projectId: number | null;
}

export interface PullRequestOfDrive {
  prNumber: number | null;
  prHeadSha: string | null;
}

export interface DriveOutcome {
  status: 'finished' | 'failed';
  endReason: string;
  artifactId: string | null;
  routes: Array<string>;
  screenshots: number;
  videoStored: boolean;
  problem: string | null;
}

export interface ScreenshotTaken {
  number: number;
  route: string;
  data: Uint8Array;
}

interface Capture {
  label: string;
  data: Uint8Array;
}

interface VideoRead {
  data: Uint8Array | null;
  lost: 'videoLost' | 'videoTooLarge' | null;
  problem: string | null;
}

interface DriveParts {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  launched: LaunchedBrowser;
  forwarder: CdpForwarder;
  folder: string;
}

interface OpenParameters {
  driveId: string;
  owner: DriveOwner;
  pullRequest: PullRequestOfDrive;
  dial: DialApp;
  environment: BrowserEnvironment;
  scratchRoot: string;
  onGone: (reason: string) => void;
}

// Connects to the DevTools protocol of a browser that was just started, trying again until it
// answers or its process ends, for at most BROWSER_START_MS.
const connectWhenReady = async (
  environment: BrowserEnvironment,
  url: string,
  exited: Promise<string>,
): Promise<Browser> => {
  const ended = { reason: null as string | null };
  exited.then(
    (reason) => {
      ended.reason = reason;
    },
    () => undefined,
  );
  const deadline = Date.now() + BROWSER_START_MS;
  let lastError = 'it never answered';
  while (Date.now() < deadline) {
    if (ended.reason !== null) throw new Error(ended.reason);
    try {
      return await environment.chromium.connectOverCDP(url, { timeout: SETTLE_MAX_MS });
    } catch (error) {
      lastError = messageOf(error);
      await sleep(200);
    }
  }
  throw new Error(
    `The browser did not answer within ${BROWSER_START_MS / 1000} seconds: ${lastError}`,
  );
};

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const VIDEO_LABEL = 'Video of the drive';

const sleep = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const routeOf = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? `${parsed.pathname}${parsed.search}${parsed.hash}`
      : null;
  } catch {
    return null;
  }
};

export const checkDriveUrl = (text: string): DriveResult<string> => {
  const parsed = URL.parse(text);
  if (parsed === null) {
    return driveRefused(
      `"${text}" is not a URL. Give the app's address in the sandbox, such as http://localhost:3000/.`,
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return driveRefused(`Only http and https URLs are opened, not ${parsed.protocol}`);
  }
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    return driveRefused(
      `${parsed.hostname} is refused: the browser opens only the app in the sandbox, on localhost, 127.0.0.1 or [::1] with the app's port`,
    );
  }
  return driveOk(parsed.href);
};

export class Drive {
  readonly id: string;
  private pullRequest: PullRequestOfDrive;
  private readonly visited: Array<string> = [];
  private readonly captures: Array<Capture> = [];
  private capturedBytes = 0;
  private routeWrites: Promise<void> = Promise.resolve();
  private actions: Promise<unknown> = Promise.resolve();
  private ending: Promise<DriveOutcome> | null = null;

  private constructor(
    private readonly parameters: OpenParameters,
    private readonly parts: DriveParts,
  ) {
    this.id = parameters.driveId;
    this.pullRequest = parameters.pullRequest;
  }

  static async open(parameters: OpenParameters): Promise<DriveResult<Drive>> {
    const folder = join(parameters.scratchRoot, parameters.driveId);
    const { environment } = parameters;
    let launched: LaunchedBrowser | null = null;
    let forwarder: CdpForwarder | null = null;
    let browser: Browser | null = null;
    try {
      await mkdir(join(folder, 'video'), { recursive: true });
      launched = await environment.launchBrowser({ folder, dial: parameters.dial });
      forwarder = await startCdpForwarder(launched.dialCdp);
      browser = await connectWhenReady(environment, forwarder.url, launched.exited);
      const context = await browser.newContext({
        viewport: VIEWPORT,
        recordVideo: { dir: join(folder, 'video'), size: VIEWPORT },
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(ACTION_TIMEOUT_MS);
      page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
      const drive = new Drive(parameters, { browser, context, page, launched, forwarder, folder });
      drive.watch();
      return driveOk(drive);
    } catch (error) {
      const diagnosis = launched?.diagnose();
      await browser?.close().catch(() => undefined);
      await forwarder?.close().catch(() => undefined);
      await launched?.close().catch(() => undefined);
      await rm(folder, { recursive: true, force: true });
      return driveRefused(
        `The browser could not be started: ${messageOf(error)}${diagnosis === undefined ? '' : `\n${diagnosis}`}`,
      );
    }
  }

  private watch(): void {
    const { page, browser, context } = this.parts;
    context.on('page', (popup) => {
      if (popup !== page) popup.close().catch(() => undefined);
    });
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      const route = routeOf(frame.url());
      if (route === null || this.visited.at(-1) === route) return;
      this.visited.push(route);
      this.routeWrites = this.routeWrites
        .then(async () => appendRoute(this.id, { route, at: new Date().toISOString() }))
        .catch((error: unknown) => {
          console.error(`Logging a route of browser drive ${this.id} failed`, error);
        });
    });
    browser.on('disconnected', () => {
      if (this.ending === null) this.parameters.onGone('browserCrashed');
    });
    this.parts.launched.exited.then(
      () => {
        if (this.ending === null) this.parameters.onGone('browserCrashed');
      },
      () => undefined,
    );
  }

  setPullRequest(pullRequest: PullRequestOfDrive): void {
    this.pullRequest = pullRequest;
  }

  pullRequestOfDrive(): PullRequestOfDrive {
    return this.pullRequest;
  }

  routes(): ReadonlyArray<string> {
    return this.visited;
  }

  screenshotCount(): number {
    return this.captures.length;
  }

  isEnding(): boolean {
    return this.ending !== null;
  }

  // Runs one call at a time; a call after the drive began ending is refused.
  private async exclusive<Value>(work: () => Promise<Value>): Promise<DriveResult<Value>> {
    const turn = this.actions.then(async () => {
      if (this.ending !== null) return driveRefused('This drive has ended');
      try {
        return driveOk(await work());
      } catch (error) {
        return driveRefused(messageOf(error));
      }
    });
    this.actions = turn.catch(() => undefined);
    return turn;
  }

  private async settle(): Promise<void> {
    const deadline = Date.now() + SETTLE_MAX_MS;
    let last = this.parts.page.url();
    let stableSince = Date.now();
    while (Date.now() < deadline) {
      await sleep(50);
      const now = this.parts.page.url();
      if (now !== last) {
        last = now;
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= SETTLE_QUIET_MS) break;
    }
    await this.parts.page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => undefined);
  }

  private where(): string {
    return routeOf(this.parts.page.url()) ?? this.parts.page.url();
  }

  async navigate(url: string): Promise<DriveResult<string>> {
    const checked = checkDriveUrl(url);
    if (!checked.ok) return checked;
    return this.exclusive(async () => {
      await this.parts.page.goto(checked.value, { waitUntil: 'load' });
      await this.settle();
      return this.where();
    });
  }

  async snapshot(): Promise<DriveResult<string>> {
    return this.exclusive(async () => {
      const text = await this.parts.page.ariaSnapshot();
      const shown =
        text.length <= SNAPSHOT_MAX_CHARS
          ? text
          : `${text.slice(0, SNAPSHOT_MAX_CHARS)}\n[snapshot cut at ${SNAPSHOT_MAX_CHARS} of ${text.length} characters]`;
      return `Page ${this.where()}\n${shown}`;
    });
  }

  private async target(role: DriveRole, name: string): Promise<Locator> {
    const found = this.parts.page.getByRole(role, { name, exact: true });
    const count = await found.count();
    if (count === 0) {
      throw new Error(
        `No ${role} named "${name}" on the page. Take a snapshot to see the names; a name must match exactly.`,
      );
    }
    if (count > 1) {
      throw new Error(`${count} elements are a ${role} named "${name}"; the name must be unique`);
    }
    return found;
  }

  async click(role: DriveRole, name: string): Promise<DriveResult<string>> {
    return this.exclusive(async () => {
      await (await this.target(role, name)).click();
      await this.settle();
      return this.where();
    });
  }

  async type(
    role: DriveRole,
    name: string,
    text: string,
    submit: boolean,
  ): Promise<DriveResult<string>> {
    return this.exclusive(async () => {
      const found = await this.target(role, name);
      await found.fill(text);
      if (submit) await found.press('Enter');
      await this.settle();
      return this.where();
    });
  }

  async screenshot(
    label: string | undefined,
    fullPage: boolean,
  ): Promise<DriveResult<ScreenshotTaken>> {
    return this.exclusive(async () => {
      if (this.captures.length >= MAX_SCREENSHOTS_PER_DRIVE) {
        throw new Error(`A drive keeps at most ${MAX_SCREENSHOTS_PER_DRIVE} screenshots`);
      }
      const data = await this.parts.page.screenshot({ type: 'png', fullPage });
      if (data.length > PROOF_SCREENSHOT_MAX_BYTES) {
        throw new Error(
          `The screenshot is ${data.length} bytes, over the 10 MB a screenshot can be stored at; take one without fullPage`,
        );
      }
      if (this.capturedBytes + data.length > MAX_SCREENSHOT_BYTES_PER_DRIVE) {
        throw new Error('The screenshots of this drive reached their total size limit');
      }
      const route = this.where();
      const number = this.captures.length + 1;
      const given = label?.trim() ?? '';
      const text = `${number}. ${given === '' ? route : given}`;
      this.captures.push({ label: text.slice(0, FRAME_LABEL_MAX), data });
      this.capturedBytes += data.length;
      return { number, route, data };
    });
  }

  // Ends the drive once, whoever asks first; later callers get the same outcome.
  async end(reason: string): Promise<DriveOutcome> {
    this.ending ??= this.finalise(reason);
    return this.ending;
  }

  private async finalise(reason: string): Promise<DriveOutcome> {
    let videoPath: string | null = null;
    try {
      videoPath = (await this.parts.page.video()?.path()) ?? null;
    } catch {
      videoPath = null;
    }
    await this.parts.context.close().catch(() => undefined);
    await this.parts.browser.close().catch(() => undefined);
    await this.parts.forwarder.close().catch(() => undefined);
    await this.parts.launched.close().catch(() => undefined);
    await this.routeWrites;
    const video = await this.readVideo(videoPath);
    const frames: RecordProofInput['frames'] = [
      ...(video.data === null
        ? []
        : [
            {
              label: VIDEO_LABEL,
              kind: 'video' as const,
              mime: 'video/webm',
              data: video.data,
            },
          ]),
      ...this.captures.map((capture) => ({
        label: capture.label,
        kind: 'screenshot' as const,
        mime: 'image/png',
        data: capture.data,
      })),
    ];
    const stored = await this.store(frames);
    const failedReason = stored.artifactId === null ? stored.failure : video.lost;
    const endReason = failedReason ?? reason;
    const status = failedReason === null ? ('finished' as const) : ('failed' as const);
    await finishDrive(this.id, { status, endReason, artifactId: stored.artifactId }).catch(
      (error: unknown) => {
        console.error(`Closing browser drive ${this.id} in the drive log failed`, error);
      },
    );
    await rm(this.parts.folder, { recursive: true, force: true });
    return {
      status,
      endReason,
      artifactId: stored.artifactId,
      routes: [...this.visited],
      screenshots: this.captures.length,
      videoStored: video.data !== null && stored.artifactId !== null,
      problem: stored.problem ?? video.problem,
    };
  }

  private async store(
    frames: RecordProofInput['frames'],
  ): Promise<{ artifactId: string | null; failure: string | null; problem: string | null }> {
    const { owner } = this.parameters;
    if (frames.length === 0) {
      return {
        artifactId: null,
        failure: 'nothingRecorded',
        problem: 'Nothing was recorded: no video and no screenshot',
      };
    }
    try {
      const stored = await recordProof({
        userId: owner.userId,
        sessionId: owner.sessionId,
        projectId: owner.projectId,
        ...(this.pullRequest.prNumber === null ? {} : { prNumber: this.pullRequest.prNumber }),
        ...(this.pullRequest.prHeadSha === null ? {} : { prHeadSha: this.pullRequest.prHeadSha }),
        title: this.pullRequest.prNumber === null ? 'Browser drive' : undefined,
        frames,
      });
      if (stored.ok) return { artifactId: stored.value.artifact.id, failure: null, problem: null };
      return {
        artifactId: null,
        failure: 'storeFailed',
        problem: `Storing the recording failed: ${stored.error.message}`,
      };
    } catch (error) {
      return {
        artifactId: null,
        failure: 'storeFailed',
        problem: `Storing the recording failed: ${messageOf(error)}`,
      };
    }
  }

  private async readVideo(videoPath: string | null): Promise<VideoRead> {
    const lost = (problem: string, reason: 'videoLost' | 'videoTooLarge'): VideoRead => ({
      data: null,
      lost: reason,
      problem,
    });
    if (videoPath === null) return lost('The browser made no video', 'videoLost');
    try {
      const data = new Uint8Array(await readFile(videoPath));
      if (data.length === 0) return lost('The video is empty', 'videoLost');
      if (data.length > PROOF_VIDEO_MAX_BYTES) {
        return lost('The video is over 50 MB, so only the screenshots are kept', 'videoTooLarge');
      }
      return { data, lost: null, problem: null };
    } catch (error) {
      return lost(`The video could not be read: ${messageOf(error)}`, 'videoLost');
    }
  }
}
