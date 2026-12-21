export const MAX_DRIVES_HUB_WIDE = 4;
export const MAX_SCREENSHOTS_PER_DRIVE = 40;
export const MAX_SCREENSHOT_BYTES_PER_DRIVE = 80 * 1024 * 1024;
export const MAX_SCREENSHOT_RETURNED_BYTES = 2 * 1024 * 1024;
export const IDLE_END_MS = 10 * 60_000;
export const MAX_DRIVE_MS = 30 * 60_000;

export const VIEWPORT = { width: 1280, height: 720 } as const;
export const SETTLE_QUIET_MS = 300;
export const SETTLE_MAX_MS = 10_000;
export const SETTLE_DOM_QUIET_MS = 250;
export const SETTLE_DOM_MAX_MS = 1_500;
export const ACTION_TIMEOUT_MS = 10_000;
export const NAVIGATION_TIMEOUT_MS = 20_000;
export const KIT_WAIT_MS = 60_000;
export const SNAPSHOT_MAX_CHARS = 40_000;

export const PROXY_HEAD_TIMEOUT_MS = 10_000;
export const REACH_ANSWER_TIMEOUT_MS = 5_000;

export const BROWSER_CDP_PORT = 9222;
export const BROWSER_PROXY_PORT = 3128;
export const BROWSER_START_MS = 20_000;
export const BROWSER_STOP_GRACE_MS = 2_000;

export const SCRIPT_MAX_STEPS = 50;
export const SCRIPT_TYPING_DELAY_MS = 70;
export const SCRIPT_DEFAULT_DWELL_MS = 500;
export const SCRIPT_MAX_DWELL_MS = 3_000;
export const SCRIPT_MAX_LATENCY_MS = 2_000;
export const SCRIPT_EXPECT_TIMEOUT_MS = 10_000;
