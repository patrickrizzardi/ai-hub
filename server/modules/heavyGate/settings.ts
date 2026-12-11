// cspell:words GOMAXPROCS clippy pytest nextest
export const HEAVY_SLOT_CORES = 4;
export const HEAVY_MAX_SLOTS_PER_RUN = 2;
export const HEAVY_RESERVED_DIVISOR = 4;
export const HEAVY_MIN_RESERVED_CORES = 2;

export const HEAVY_QUEUE_POLL_SECONDS = 1;
export const HEAVY_QUEUE_REPORT_SECONDS = 30;

export const HEAVY_SLOTS_DIR_NAME = 'hub-heavy-slots';

export const HEAVY_GATED_COMMANDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  bun: ['test ', 'run test', 'run validate'],
  cargo: ['test ', 'nextest ', 'build ', 'check ', 'clippy ', 'bench '],
  go: ['test ', 'build ', 'vet '],
  npm: ['test ', 'run test'],
  pnpm: ['test ', 'run test'],
  pytest: [''],
};
