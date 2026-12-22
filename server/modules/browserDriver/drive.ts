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
  MAX_SCREENSHOT_BYTES_PER_DRIVE,
  MAX_SCREENSHOTS_PER_DRIVE,
  NAVIGATION_TIMEOUT_MS,
  VIEWPORT,
} from './limits';
import { checkDriveUrl, routeOf } from './driveUrl';
import { applyNetworkLatency } from './networkLatency';
import { routeOfPage, snapshotOfPage } from './pageState';
import { runSteps } from './scriptRunner';
import type { ScriptOutcome } from './scriptRunner';
import type { ScriptStep } from './scriptSteps';
import { settlePage } from './settle';
import { TakeVideo } from './takeVideo';
import type { BrowserEnvironment } from './kit';
import { startCdpForwarder } from './cdpForwarder';
import { connectWhenReady } from './connectWhenReady';
import type { CdpForwarder } from './cdpForwarder';
import type { LaunchedBrowser } from './browserLaunch';
import type { DialApp } from './reach';
import type { HostEntry } from './hostEntry';
import { driveOk, driveRefused, messageOf } from './result';
import type { DriveResult } from './result';
import type { DriveRole } from './roles';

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
  allowedHosts: () => Promise<ReadonlyArray<HostEntry>>;
  environment: BrowserEnvironment;
  scratchRoot: string;
  onGone: (reason: string) => void;
}

const VIDEO_LABEL = 'Video of the drive';

export { checkDriveUrl };

export class Drive {
  readonly id: string;
  private pullRequest: PullRequestOfDrive;
  private readonly visited: Array<string> = [];
  private readonly captures: Array<Capture> = [];
  private capturedBytes = 0;
  private routeWrites: Promise<void> = Promise.resolve();
  private actions: Promise<unknown> = Promise.resolve();
  private ending: Promise<DriveOutcome> | null = null;
  private take: TakeVideo | null = null;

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
      launched = await environment.launchBrowser({
        folder,
        dial: parameters.dial,
        allowedHosts: parameters.allowedHosts,
      });
      forwarder = await startCdpForwarder(launched.dialCdp);
      browser = await connectWhenReady(environment.chromium, forwarder.url, launched.exited);
      const context = await browser.newContext({
        viewport: VIEWPORT,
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
    await settlePage(this.parts.page);
  }

  private where(): string {
    return routeOfPage(this.parts.page);
  }

  private async ensureTake(): Promise<void> {
    this.take ??= await TakeVideo.start(this.parts.page, join(this.parts.folder, 'video'));
  }

  async navigate(url: string): Promise<DriveResult<string>> {
    const checked = checkDriveUrl(url, await this.parameters.allowedHosts());
    if (!checked.ok) return checked;
    return this.exclusive(async () => {
      await this.parts.page.goto(checked.value, { waitUntil: 'load' });
      await this.settle();
      await this.ensureTake();
      return this.where();
    });
  }

  async snapshot(): Promise<DriveResult<string>> {
    return this.exclusive(async () => snapshotOfPage(this.parts.page));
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
      const found = await this.target(role, name);
      await this.take?.glideTo(found);
      await found.click();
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
      await this.take?.glideTo(found);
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

  async runScript(
    steps: ReadonlyArray<ScriptStep>,
    options: { dwellMs: number; latencyMs: number; allowedHosts: ReadonlyArray<HostEntry> },
  ): Promise<DriveResult<ScriptOutcome>> {
    return this.exclusive(async () => {
      if (options.latencyMs > 0) await applyNetworkLatency(this.parts.page, options.latencyMs);
      return runSteps(this.parts.page, steps, {
        dwellMs: options.dwellMs,
        allowedHosts: options.allowedHosts,
        onFirstPageRendered: async () => this.ensureTake(),
        glideTo: async (target) => this.take?.glideTo(target),
      });
    });
  }

  async end(reason: string, keep: 'store' | 'discard' = 'store'): Promise<DriveOutcome> {
    this.ending ??= keep === 'store' ? this.finalise(reason) : this.discard(reason);
    return this.ending;
  }

  private async closeBrowser(): Promise<void> {
    await this.parts.context.close().catch(() => undefined);
    await this.parts.browser.close().catch(() => undefined);
    await this.parts.forwarder.close().catch(() => undefined);
    await this.parts.launched.close().catch(() => undefined);
    await this.routeWrites;
  }

  private async discard(reason: string): Promise<DriveOutcome> {
    await this.take?.discard();
    await this.closeBrowser();
    await finishDrive(this.id, { status: 'failed', endReason: reason, artifactId: null }).catch(
      (error: unknown) => {
        console.error(`Closing browser drive ${this.id} in the drive log failed`, error);
      },
    );
    await rm(this.parts.folder, { recursive: true, force: true });
    return {
      status: 'failed',
      endReason: reason,
      artifactId: null,
      routes: [...this.visited],
      screenshots: 0,
      videoStored: false,
      problem: null,
    };
  }

  private async finalise(reason: string): Promise<DriveOutcome> {
    let videoPath: string | null = null;
    try {
      videoPath = (await this.take?.stop()) ?? null;
    } catch {
      videoPath = null;
    }
    await this.closeBrowser();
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
    if (videoPath === null) {
      return this.take === null
        ? { data: null, lost: null, problem: null }
        : lost('The browser made no video', 'videoLost');
    }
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
