import type { DriveOutcome } from '../../browserDriver/drive';
import type { DriveRole } from '../../browserDriver/roles';
import type { ScriptStep } from '../../browserDriver';

export interface BrowserRole {
  role: DriveRole;
  name: string;
}

export interface DriveOpened {
  opened: boolean;
  prNumber: number | null;
  prHeadSha: string | null;
  note: string | null;
  warning: string | null;
}

export interface PageAt {
  route: string;
  note: string | null;
}

export interface ScreenshotAnswer {
  number: number;
  route: string;
  bytes: number;
  png: string | null;
  note: string | null;
}

export type ScriptAnswer =
  | { ok: true; steps: number; seconds: number; outcome: DriveOutcome; warning: string | null }
  | {
      ok: false;
      warning: string | null;
      step: number;
      stepText: string;
      reason: string;
      routes: ReadonlyArray<string>;
      snapshot: string;
      png: string | null;
    };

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
    runScript: (input: {
      steps: ReadonlyArray<ScriptStep>;
      prNumber?: number | undefined;
      headSha?: string | undefined;
      latencyMs?: number | undefined;
      dwellMs?: number | undefined;
    }) => Promise<ScriptAnswer>;
    endDrive: () => Promise<DriveOutcome | null>;
  };
}
