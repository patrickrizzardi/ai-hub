import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { DRIVE_ROLES } from '../../browserDriver/roles';
import {
  ACTION_TIMEOUT_MS,
  IDLE_END_MS,
  MAX_DRIVE_MS,
  MAX_DRIVES_HUB_WIDE,
  MAX_SCREENSHOT_RETURNED_BYTES,
  MAX_SCREENSHOTS_PER_DRIVE,
  NAVIGATION_TIMEOUT_MS,
  SNAPSHOT_MAX_CHARS,
} from '../../browserDriver/limits';
import type { DriveOutcome } from '../../browserDriver/drive';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * The seven browser tools: an agent drives an app it booted in its own sandbox through a headless
 * browser the hub runs (server/modules/browserDriver/, over sessions/hubBrowser.ts). The hub, not
 * the agent, records the video and the screenshots, logs the drive and stores the recording as a
 * proof artifact, so none of it can be left out, cut or made up by the agent. Each is granted by
 * attaching it to the agent (shared/validation/Claude.ts attachedHubTools), and every call checks
 * the grant again.
 *
 * The descriptions are everything the calling agent knows about these tools
 * (.claude/rules/tool-descriptions.md).
 */

const minutesOf = (milliseconds: number): number => milliseconds / 60_000;

const DRIVE_LIMITS = `A drive ends when the agent calls browser_end_drive, after ${minutesOf(IDLE_END_MS)} minutes without a browser call, ${minutesOf(MAX_DRIVE_MS)} minutes after it began, when the session's run ends or when the browser crashes; the hub then stores the recording, so the agent has nothing to stop or save`;

const OPENS_DRIVE =
  "It opens the session's drive first when there is none, so no start call is needed";

export const BROWSER_START_DRIVE_DESCRIPTION = `Open this session's browser drive, or on the drive already open set the pull request it records. A drive is one headless browser tab, with a 1280 by 720 window, that the hub runs and records as video, and every page it visits is logged by the hub. It reaches only the app in this sandbox, on localhost, 127.0.0.1 or [::1] at the app's own port, so boot the app in the sandbox first. ${DRIVE_LIMITS}, as a proof artifact whose id browser_end_drive gives, and a proof for a new head SHA of the same pull request replaces the proofs of its older heads, while drives on the same head all stay. The hub allows ${MAX_DRIVES_HUB_WIDE} drives at once across all sessions and one per session. The pull request is optional and belongs to the session's project; once a drive has one, it cannot be changed. Refused: a pull request number for a session with no project, a second pull request on a drive that has one, no free drive, the browser kit still downloading on the hub's first use (retry shortly) and a browser that cannot start.`;

export const BROWSER_NAVIGATE_DESCRIPTION = `Open a URL in the drive's tab and answer with the page's route once it settles (the address stays the same for 300 ms after loading, so a redirect is followed). ${OPENS_DRIVE}. Only http and https URLs on localhost, 127.0.0.1 or [::1] are opened, at the app's port in this sandbox; any other host, file or data URL is refused. A page that does not load within ${NAVIGATION_TIMEOUT_MS / 1000} seconds is refused. A new tab a page opens is closed at once, since a drive has one tab.`;

export const BROWSER_SNAPSHOT_DESCRIPTION = `Read the drive's current page as its accessibility tree, in text: each element's role and accessible name, which browser_click and browser_type take. Read-only. ${OPENS_DRIVE}, on a blank page. Text over ${SNAPSHOT_MAX_CHARS} characters is cut, with a marker saying so.`;

export const BROWSER_CLICK_DESCRIPTION = `Click the one element of the drive's page that has the given role and exactly the given accessible name, then wait for the page to settle, and answer with the page's route. ${OPENS_DRIVE}, on a blank page. Refused, with the number found, when no element or more than one has that role and name; browser_snapshot shows the names. A click that does not finish within ${ACTION_TIMEOUT_MS / 1000} seconds is refused.`;

export const BROWSER_TYPE_DESCRIPTION = `Replace the text of the one field of the drive's page that has the given role and exactly the given accessible name, optionally press Enter, wait for the page to settle, and answer with the page's route. ${OPENS_DRIVE}, on a blank page. Refused, with the number found, when no element or more than one has that role and name, and when the element is not a field that takes text. A call that does not finish within ${ACTION_TIMEOUT_MS / 1000} seconds is refused.`;

export const BROWSER_SCREENSHOT_DESCRIPTION = `Take a PNG screenshot of the drive's page and keep it in the drive's recording, numbered in order; the hub stores it with the video when the drive ends. A drive keeps at most ${MAX_SCREENSHOTS_PER_DRIVE} screenshots, each at most 10 MB and all at most 80 MB, and a screenshot over the limit is refused. The image is returned to you when it is at most ${MAX_SCREENSHOT_RETURNED_BYTES / (1024 * 1024)} MiB; a larger one is stored and not returned. ${OPENS_DRIVE}, on a blank page.`;

export const BROWSER_END_DRIVE_DESCRIPTION =
  "End this session's browser drive now: the hub closes the browser, stores the video and the screenshots as a proof artifact and closes the drive's log entry. Answers with the artifact's id, the routes the browser visited, in order, and how many screenshots were kept. A drive stored without its video, or not stored at all, is reported as such, with the reason. Answers that no drive is open when there is none, which is not an error. It never opens a drive. Another drive can be started afterwards.";

const startInput = {
  prNumber: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "The pull request this drive proves, in the session's project; left out, the drive has none, which is fine for a drive that proves nothing",
    ),
  headSha: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/)
    .optional()
    .describe(
      "The pull request's head commit, lowercase hex of 7 to 64 characters, as pr_read gives it; left out, none is recorded",
    ),
};

const roleInput = {
  role: z.enum(DRIVE_ROLES).describe("The element's accessible role, as browser_snapshot shows it"),
  name: z
    .string()
    .min(1)
    .max(500)
    .describe("The element's accessible name, matched exactly, as browser_snapshot shows it"),
};

const navigateInput = {
  url: z
    .string()
    .min(1)
    .max(2000)
    .describe(
      "The address, such as http://localhost:3000/login, at the app's port in this sandbox",
    ),
};

const typeInput = {
  ...roleInput,
  text: z.string().max(10_000).describe('The text to put in the field; an empty string clears it'),
  submit: z
    .boolean()
    .optional()
    .describe('true presses Enter after the text; left out or false, does not'),
};

const screenshotInput = {
  label: z
    .string()
    .max(150)
    .optional()
    .describe("The screenshot's label in the recording; left out, the page's route is its label"),
  fullPage: z
    .boolean()
    .optional()
    .describe('true captures the whole scrolling page; left out or false, the visible window'),
};

const none = {};

const noteLine = (note: string | null): string => (note === null ? '' : `\n${note}`);

export const startText = (answer: Awaited<ReturnType<HubOps['browser']['startDrive']>>): string => {
  const pullRequest =
    answer.prNumber === null && answer.prHeadSha === null
      ? 'no pull request'
      : `pull request ${answer.prNumber ?? 'unset'}${answer.prHeadSha === null ? '' : ` at ${answer.prHeadSha}`}`;
  return `${answer.opened ? 'Drive opened' : 'Drive already open'}, with ${pullRequest}.${noteLine(answer.note)}`;
};

export const endText = (outcome: DriveOutcome | null): string => {
  if (outcome === null) return 'No browser drive is open for this session.';
  const routes = outcome.routes.length === 0 ? 'none' : outcome.routes.join(' -> ');
  const stored =
    outcome.artifactId === null
      ? `The recording was not stored: ${outcome.problem ?? outcome.endReason}.`
      : `The recording is proof artifact ${outcome.artifactId}${outcome.videoStored ? '' : ` (without its video: ${outcome.problem ?? 'the video was lost'})`}.`;
  return `Drive ended. ${stored}\nRoutes visited: ${routes}.\nScreenshots kept: ${outcome.screenshots}.`;
};

interface ImageResult {
  [field: string]: unknown;
  content: Array<
    { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
  >;
  isError?: boolean;
}

export const browserStartDriveTool = (ops: HubOps): ReturnType<typeof tool<typeof startInput>> =>
  tool(
    'browser_start_drive',
    BROWSER_START_DRIVE_DESCRIPTION,
    startInput,
    async ({ prNumber, headSha }) => {
      try {
        return toolText(startText(await ops.browser.startDrive({ prNumber, headSha })));
      } catch (error) {
        return failure('Drive not started', error);
      }
    },
  );

export const browserNavigateTool = (ops: HubOps): ReturnType<typeof tool<typeof navigateInput>> =>
  tool('browser_navigate', BROWSER_NAVIGATE_DESCRIPTION, navigateInput, async ({ url }) => {
    try {
      const page = await ops.browser.navigate({ url });
      return toolText(`Page ${page.route}${noteLine(page.note)}`);
    } catch (error) {
      return failure('Navigation refused', error);
    }
  });

export const browserSnapshotTool = (ops: HubOps): ReturnType<typeof tool<typeof none>> =>
  tool(
    'browser_snapshot',
    BROWSER_SNAPSHOT_DESCRIPTION,
    none,
    async () => {
      try {
        const snapshot = await ops.browser.snapshot();
        return toolText(`${snapshot.text}${noteLine(snapshot.note)}`);
      } catch (error) {
        return failure('Snapshot refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );

export const browserClickTool = (ops: HubOps): ReturnType<typeof tool<typeof roleInput>> =>
  tool('browser_click', BROWSER_CLICK_DESCRIPTION, roleInput, async ({ role, name }) => {
    try {
      const page = await ops.browser.click({ role, name });
      return toolText(`Clicked. Page ${page.route}${noteLine(page.note)}`);
    } catch (error) {
      return failure('Click refused', error);
    }
  });

export const browserTypeTool = (ops: HubOps): ReturnType<typeof tool<typeof typeInput>> =>
  tool(
    'browser_type',
    BROWSER_TYPE_DESCRIPTION,
    typeInput,
    async ({ role, name, text, submit }) => {
      try {
        const page = await ops.browser.type({ role, name, text, submit: submit === true });
        return toolText(`Typed. Page ${page.route}${noteLine(page.note)}`);
      } catch (error) {
        return failure('Typing refused', error);
      }
    },
  );

export const browserScreenshotTool = (
  ops: HubOps,
): ReturnType<typeof tool<typeof screenshotInput>> =>
  tool(
    'browser_screenshot',
    BROWSER_SCREENSHOT_DESCRIPTION,
    screenshotInput,
    async ({ label, fullPage }): Promise<ImageResult> => {
      try {
        const shot = await ops.browser.screenshot({ label, fullPage: fullPage === true });
        const text = `Screenshot ${shot.number} of ${shot.route} kept (${shot.bytes} bytes).${
          shot.png === null ? ' It is too large to show here; it is stored in the recording.' : ''
        }${noteLine(shot.note)}`;
        return {
          content: [
            { type: 'text', text },
            ...(shot.png === null
              ? []
              : [{ type: 'image' as const, data: shot.png, mimeType: 'image/png' }]),
          ],
        };
      } catch (error) {
        return failure('Screenshot refused', error);
      }
    },
  );

export const browserEndDriveTool = (ops: HubOps): ReturnType<typeof tool<typeof none>> =>
  tool('browser_end_drive', BROWSER_END_DRIVE_DESCRIPTION, none, async () => {
    try {
      return toolText(endText(await ops.browser.endDrive()));
    } catch (error) {
      return failure('Drive not ended', error);
    }
  });
