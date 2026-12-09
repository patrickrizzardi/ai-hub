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
process.exit(await chain.exited);
