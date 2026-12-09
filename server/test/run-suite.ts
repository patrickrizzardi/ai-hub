import { applyConnectionEnv } from './connection-env';
import { SUITE_TEST_TIMEOUT_MS, SUITE_WORKERS } from './suiteSettings';
import { dropRun, newRunId } from './template-database';

/*
 * `bun run test`: runs the whole suite, then drops every scratch database the run made. A test file
 * does not drop its own (DROP DATABASE forces a checkpoint, too slow for a hook), so without this a
 * run left about one database per file on the Postgres for the next run's sweep, and runs on a
 * Postgres that outlives them piled up leftovers faster than the age sweep dropped them.
 *
 * The run's id is handed to every process of the run (HUB_TEST_RUN_ID, read by scratchName), so the
 * drop takes this run's databases and never another run's on the same Postgres. A run killed before
 * it gets here (SIGKILL) leaves its databases to the age sweep (sweepScratch) of the next run.
 * SIGINT and SIGTERM reach the suite and then this: the drop still runs.
 */
applyConnectionEnv();
const runId = newRunId();

// file paths narrow the run (`bun run test server/test/a.test.ts server/test/b.test.ts`): --parallel
// gives every file its own process, which two files that import the harness need, where a bare
// `bun test <file> <file>` shares one module registry and the second file fails to start
const filters = Bun.argv.slice(2);
const suite = Bun.spawn(
  [
    'bun',
    'test',
    ...(filters.length > 0 ? filters : ['.']),
    `--parallel=${SUITE_WORKERS}`,
    `--timeout=${SUITE_TEST_TIMEOUT_MS}`,
  ],
  {
    env: { ...Bun.env, HUB_TEST_RUN_ID: runId },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  },
);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => suite.kill(signal));

const exitCode = await suite.exited;
const dropped = await dropRun(runId);
console.log(`Dropped the ${dropped} scratch databases of run ${runId}`);
process.exit(exitCode);
