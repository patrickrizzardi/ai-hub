/*
 * Every number the browser driver (drives.ts, drive.ts) holds itself to, in one place. The caps keep
 * one agent from holding the hub's browsers or its disk; the times keep a forgotten drive from
 * living on after the agent has gone.
 */

export const MAX_DRIVES_HUB_WIDE = 4;
export const MAX_SCREENSHOTS_PER_DRIVE = 40;
export const MAX_SCREENSHOT_BYTES_PER_DRIVE = 80 * 1024 * 1024;
// a screenshot larger than this is stored but not handed back to the agent as an image
export const MAX_SCREENSHOT_RETURNED_BYTES = 2 * 1024 * 1024;
export const IDLE_END_MS = 10 * 60_000;
export const MAX_DRIVE_MS = 30 * 60_000;

export const VIEWPORT = { width: 1280, height: 720 } as const;
// how long the URL must stay unchanged after a navigation, and the most a settle may take
export const SETTLE_QUIET_MS = 300;
export const SETTLE_MAX_MS = 10_000;
export const ACTION_TIMEOUT_MS = 10_000;
export const NAVIGATION_TIMEOUT_MS = 20_000;
export const KIT_WAIT_MS = 60_000;
export const SNAPSHOT_MAX_CHARS = 40_000;

export const PROXY_HEAD_TIMEOUT_MS = 10_000;
export const REACH_ANSWER_TIMEOUT_MS = 5_000;

// inside the browser's sandbox: where Chromium serves the DevTools protocol, which the hub reaches
// through the sandbox's reach socket, and where the relay serves the hub's proxy for the browser
export const BROWSER_CDP_PORT = 9222;
export const BROWSER_PROXY_PORT = 3128;
// how long the hub waits for a launched browser to answer the DevTools protocol
export const BROWSER_START_MS = 20_000;
export const BROWSER_STOP_GRACE_MS = 2_000;
