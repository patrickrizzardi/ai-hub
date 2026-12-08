import type { DriveOutcome } from '../../browserDriver/drive';
import type { DriveRole } from '../../browserDriver/roles';

/*
 * The operations behind the browser tools (claude/tools/browser.ts), part of HubOps (contract.ts):
 * the hub's browser driver (browserDriver/) bound to the calling session by sessions/hubBrowser.ts.
 * Each opens the session's drive when it has none, so none needs a start before it; a refusal is a
 * HubToolError. `note` is what became of the session's earlier drive, given once.
 */

export interface BrowserRole {
  role: DriveRole;
  name: string;
}

export interface DriveOpened {
  // false when the drive was already open
  opened: boolean;
  prNumber: number | null;
  prHeadSha: string | null;
  note: string | null;
}

export interface PageAt {
  route: string;
  note: string | null;
}

export interface ScreenshotAnswer {
  number: number;
  route: string;
  bytes: number;
  // base64 of the PNG; null when it is too large to hand back (it is stored all the same)
  png: string | null;
  note: string | null;
}

export interface BrowserOps {
  browser: {
    startDrive: (input: {
      prNumber?: number | undefined;
      headSha?: string | undefined;
    }) => Promise<DriveOpened>;
    navigate: (input: { url: string }) => Promise<PageAt>;
    snapshot: () => Promise<{ text: string; note: string | null }>;
    click: (input: BrowserRole) => Promise<PageAt>;
    type: (input: BrowserRole & { text: string; submit: boolean }) => Promise<PageAt>;
    screenshot: (input: {
      label?: string | undefined;
      fullPage: boolean;
    }) => Promise<ScreenshotAnswer>;
    // null when the session had no open drive
    endDrive: () => Promise<DriveOutcome | null>;
  };
}
