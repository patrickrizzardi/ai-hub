import { applyConnectionEnv } from './connection-env';
import { sampleContention } from './contentionProbe';
import { budgetWarning, estimateIdleWall } from './suiteBudget';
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
const startedAt = performance.now();
const contention = sampleContention();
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
const signalsReceived: Array<NodeJS.Signals> = [];
const forwardSignal = (signal: NodeJS.Signals): void => {
  signalsReceived.push(signal);
  suite.kill(signal);
};
process.on('SIGINT', forwardSignal);
process.on('SIGTERM', forwardSignal);

const exitCode = await suite.exited;
const wallSeconds = (performance.now() - startedAt) / 1000;
const contentionSamples = contention.stop();
const dropStartedAt = performance.now();
const dropped = await dropRun(runId);
const dropSeconds = (performance.now() - dropStartedAt) / 1000;
console.log(
  `Dropped the ${dropped} scratch databases of run ${runId} in ${dropSeconds.toFixed(1)} s`,
);

const usage = suite.resourceUsage();
const cpuText =
  usage === undefined
    ? 'CPU unknown'
    : `${(Number(usage.cpuTime.total) / 1_000_000).toFixed(0)} s CPU`;
const wallText = `${wallSeconds.toFixed(0)} s wall as run, ${cpuText}`;
const estimate = estimateIdleWall(contentionSamples);
if (signalsReceived.length > 0) {
  console.log(`Suite time: ${wallText}; the run was interrupted, so no idle-box estimate`);
} else if (filters.length > 0) {
  console.log(`Suite time: ${wallText}`);
} else if ('unavailable' in estimate) {
  console.warn(`Suite time: ${wallText}; no idle-box estimate: ${estimate.unavailable}`);
} else {
  console.log(
    `Suite time: ${wallText}, about ${estimate.seconds.toFixed(0)} s on an idle box (an estimate, not calibrated against a quiet run: the wall time with each second divided by the load other work put on the box; ${estimate.unmeasuredSeconds.toFixed(0)} s of it unmeasured and counted as unloaded)`,
  );
  const overBudget = budgetWarning(estimate.seconds);
  if (overBudget !== undefined) console.warn(overBudget);
}
process.exit(exitCode);
