// cspell:words GOMAXPROCS clippy pytest nextest ungated
export const HEAVY_SLOT_CORES = 4;
export const HEAVY_MAX_SLOTS_PER_RUN = 2;
export const HEAVY_RESERVED_DIVISOR = 4;
export const HEAVY_MIN_RESERVED_CORES = 2;

export const HEAVY_QUEUE_POLL_SECONDS = 1;
export const HEAVY_QUEUE_TICKETS = 64;

export const HEAVY_SLOTS_DIR_NAME = 'hub-heavy-slots';

// What a gated command looks like: the first two arguments joined by a space, matched as a shell
// pattern. A pattern ending in `*` is a prefix; any other must match the whole text.
export const HEAVY_GATED_COMMANDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  bun: ['test *', 'run test', 'run test:*', 'run validate', 'run validate:*'],
  cargo: ['test *', 'nextest *', 'build *', 'check *', 'clippy *', 'bench *'],
  go: ['test *', 'build *', 'vet *'],
  npm: ['test *', 'run test', 'run test:*'],
  pnpm: ['test *', 'run test', 'run test:*'],
  pytest: ['*'],
};

// First arguments that print information and run no tests, so they never wait in line.
export const HEAVY_UNGATED_FIRST_ARGUMENTS: Readonly<Record<string, ReadonlyArray<string>>> = {
  pytest: ['--help', '-h', '--version', '-V'],
};
