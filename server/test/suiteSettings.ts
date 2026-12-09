import { availableParallelism } from 'node:os';

export const SUITE_MAX_WORKERS = 8;
export const SUITE_WORKERS = Math.min(SUITE_MAX_WORKERS, availableParallelism());
export const SUITE_TEST_TIMEOUT_MS = 75_000;
