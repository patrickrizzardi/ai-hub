import { join } from 'node:path';
import type { Browser, BrowserType } from 'playwright-core';
import { playwright, RELEASES } from '../toolchains/definitions/playwright';
import { toolchains } from '../toolchains/toolchains';
import { confinedLauncher } from './browserLaunch';
import type { LaunchBrowser } from './browserLaunch';
import { KIT_WAIT_MS } from './limits';
import { driveOk, driveRefused, messageOf } from './result';
import type { DriveResult } from './result';

/*
 * The Playwright kit the hub's browser driver launches (toolchains/definitions/playwright.ts): the
 * hub installs it itself, once, through the toolchains installer, so a project needs no toolchain
 * attached for its agents to drive a browser. The kit holds playwright-core, the headless Chromium
 * and Playwright's own ffmpeg, which records the video. The install is started on the first drive
 * and its promise kept; a drive that finds it still downloading waits for it up to KIT_WAIT_MS and
 * then refuses with a message to retry, the download going on.
 *
 * The browser runs in its own bubblewrap (browserLaunch.ts), and playwright-core only connects to it
 * over the DevTools protocol, so `chromium` here is the connecting half. The launcher is the
 * confined one in production; a test hands in its own environment (useBrowserEnvironmentForTests)
 * with a launcher that runs the browser in the test's own process tree, because the test's host has
 * no namespaces to give it.
 */

export interface BrowserEnvironment {
  chromium: BrowserType<Browser>;
  launchBrowser: LaunchBrowser;
}

interface KitFolders {
  core: string;
  browsers: string;
  fontconfig: string;
}

let injected: BrowserEnvironment | null = null;
let installing: Promise<BrowserEnvironment> | null = null;

export const foldersOfKit = (installPath: string): KitFolders => ({
  core: join(installPath, 'core', 'index.mjs'),
  browsers: join(installPath, 'browsers'),
  fontconfig: join(installPath, 'fonts', 'fonts.conf'),
});

const newestVersion = (): string => {
  const [newest] = Object.keys(RELEASES).sort((a, b) =>
    b.localeCompare(a, 'en', { numeric: true }),
  );
  if (newest === undefined) throw new Error('The Playwright toolchain has no release');
  return newest;
};

// What the installed kit gives a drive: the connecting half of playwright-core and the confined
// launcher over the kit's headless shell.
export const environmentOfKit = (
  installPath: string,
  revision: string,
  chromium: BrowserType<Browser>,
): BrowserEnvironment => {
  const folders = foldersOfKit(installPath);
  const installFolder = join(folders.browsers, `chromium_headless_shell-${revision}`);
  return {
    chromium,
    launchBrowser: confinedLauncher({
      executable: join(installFolder, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
      installFolder,
      fontconfigFile: folders.fontconfig,
    }),
  };
};

const installKit = async (): Promise<BrowserEnvironment> => {
  const version = newestVersion();
  const installed = await toolchains().states.install(playwright, version);
  const folders = foldersOfKit(installed.path);
  Bun.env['PLAYWRIGHT_BROWSERS_PATH'] = folders.browsers;
  const core = (await import(folders.core)) as { chromium: BrowserType<Browser> };
  const release = RELEASES[version];
  if (release === undefined) throw new Error(`The Playwright toolchain has no release ${version}`);
  return environmentOfKit(installed.path, release.revision, core.chromium);
};

export const browserEnvironment = async (): Promise<DriveResult<BrowserEnvironment>> => {
  if (injected !== null) return driveOk(injected);
  installing ??= installKit();
  const pending = installing;
  pending.catch(() => {
    if (installing === pending) installing = null;
  });
  const timedOut = Promise.withResolvers<'timeout'>();
  const timer = setTimeout(() => {
    timedOut.resolve('timeout');
  }, KIT_WAIT_MS);
  try {
    const outcome = await Promise.race([pending, timedOut.promise]);
    if (outcome === 'timeout') {
      return driveRefused(
        'The browser kit is still downloading on the hub (about 135 MB, once). Try again in a minute.',
      );
    }
    return driveOk(outcome);
  } catch (error) {
    return driveRefused(`The browser kit could not be installed: ${messageOf(error)}`);
  } finally {
    clearTimeout(timer);
  }
};

// For a test: the browser environment every drive uses, instead of the installed kit.
export const useBrowserEnvironmentForTests = (next: BrowserEnvironment | null): void => {
  injected = next;
};
