import { readConfig } from './config';
import { runGuard } from './guard';
import { HUB_RUN_USAGE, HUB_WAIT_USAGE, stopResultText } from './messages';
import { stopTree } from './stop';
import { runWait } from './wait';
import { parseWaitArguments } from './waitArguments';

/*
 * The one entry point of the in-sandbox idle watch, run (never imported by the hub) as
 *
 *   bun main.ts run guard <shellPid>   the guard of one Bash call (hub-run guard, started by the hub's hook)
 *   bun main.ts run --stop <pid>       stop a process tree (hub-run --stop)
 *   bun main.ts wait <hub-wait arguments>
 *
 * hub-run and hub-wait are two small shell scripts that run it with `run` and `wait`. Needs only
 * Node's built-ins. A mistake in the arguments or the environment prints its message and exits 2.
 */

const EXIT_USAGE = 2;
const EXIT_NOTHING_TO_STOP = 1;

const parsePid = (text: string | undefined): number | null => {
  const pid = Number(text);
  return Number.isInteger(pid) && pid > 1 ? pid : null;
};

const runHubRun = async (argv: ReadonlyArray<string>): Promise<number> => {
  const [command, value] = argv;
  const pid = parsePid(value);
  if (argv.length !== 2 || (command !== 'guard' && command !== '--stop')) {
    console.error(HUB_RUN_USAGE);
    return EXIT_USAGE;
  }
  if (pid === null) {
    console.error(stopResultText.refusedPid(value ?? ''));
    return EXIT_USAGE;
  }
  const config = readConfig();
  if (command === 'guard') {
    await runGuard(pid, config, process.argv[1] ?? '');
    return 0;
  }
  const result = await stopTree(pid, config);
  if (result.kind === 'own-session') {
    console.error(stopResultText.refusedSession(pid));
    return EXIT_USAGE;
  }
  if (result.kind === 'nothing-running') {
    console.log(stopResultText.nothingRunning(pid));
    return EXIT_NOTHING_TO_STOP;
  }
  console.log(stopResultText.stopped(pid, result.stopped));
  return 0;
};

const runHubWait = async (argv: ReadonlyArray<string>): Promise<number> => {
  const parsed = parseWaitArguments(argv);
  if (parsed.kind === 'error') {
    console.error(parsed.message);
    return EXIT_USAGE;
  }
  const result = await runWait(parsed.wait, readConfig());
  console.log(result.text);
  return result.exitCode;
};

const main = async (): Promise<number> => {
  const [program, ...rest] = process.argv.slice(2);
  if (program === 'run') return runHubRun(rest);
  if (program === 'wait') return runHubWait(rest);
  console.error(`${HUB_RUN_USAGE}\n${HUB_WAIT_USAGE}`);
  return EXIT_USAGE;
};

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`hub: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = EXIT_USAGE;
  },
);
