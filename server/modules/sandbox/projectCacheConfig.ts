export const SANDBOX_CACHE = '/cache';

export const WORKTREE_DOT_CACHE_UNIT = 'worktree-dot-cache';
export const XDG_CACHE_UNIT = 'xdg';
export const FLATTENED_UNITS: ReadonlyArray<string> = [XDG_CACHE_UNIT, WORKTREE_DOT_CACHE_UNIT];

export const PROJECT_CACHE_CAP_BYTES = 20 * 1024 ** 3;
export const PROJECT_CACHE_EVICT_TO_BYTES = Math.floor(PROJECT_CACHE_CAP_BYTES * 0.9);
export const PROJECT_CACHE_IN_USE_MS = 60 * 60_000;
export const PROJECT_CACHE_SCAN_INTERVAL_MS = 5 * 60_000;
