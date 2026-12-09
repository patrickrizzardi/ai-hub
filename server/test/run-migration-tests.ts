import { SUITE_TEST_TIMEOUT_MS } from './suiteSettings';

const chain = Bun.spawn(
  [
    'bun',
    'test',
    './server/migration-tests/chain.migration.ts',
    `--timeout=${SUITE_TEST_TIMEOUT_MS}`,
  ],
  { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' },
);
const forwardSignal = (signal: NodeJS.Signals): void => chain.kill(signal);
process.on('SIGINT', forwardSignal);
process.on('SIGTERM', forwardSignal);
process.exit(await chain.exited);
