import { availableParallelism } from 'node:os';

export const SUITE_MAX_WORKERS = 8;
export const workersForCores = (usableCores: number): number =>
  Math.max(1, Math.min(SUITE_MAX_WORKERS, usableCores));
export const SUITE_WORKERS = workersForCores(availableParallelism());
export const SUITE_TEST_TIMEOUT_MS = 75_000;
