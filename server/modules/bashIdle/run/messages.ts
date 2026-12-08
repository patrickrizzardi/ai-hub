import type { ShownOutput } from './output';

/*
 * The words the idle watch says to an agent: a returned call's nudge, hub-wait's results and
 * hub-run's. They go to a model that cannot ask what a line means, so each says what happened,
 * what state the process is in and what the agent can do, with the commands to type.
 */

export const formatDuration = (ms: number): string => {
  if (ms >= 60_000) {
    const minutes = Math.round(ms / 60_000);
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  const seconds = Math.round(ms / 100) / 10;
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
};

const KEEP_WAITING_OPTIONS =
  "add --log FILE --ok 'text that means done' --fail 'text that means failed' to return on a line in a log, or --until 'check command' to return when a check passes";

// The output as it is shown: what there is of it, and where the rest is.
export const outputBlock = (shown: ShownOutput, path: string | null): string => {
  const where = path === null ? '' : ` Full output: ${path}`;
  if (shown.text.trim() === '') return `(no output.${where})`;
  const omitted =
    shown.omittedBytes > 0 ? `[${shown.omittedBytes} earlier bytes not shown.${where}]\n` : '';
  return `${omitted}${shown.text.replace(/\n$/, '')}`;
};

// What the guard writes into the output of a call it returns, which the agent reads as the result.
export const returnedCallText = ({
  idleMs,
  groupId,
  shown,
  outputPath,
}: {
  idleMs: number;
  groupId: number;
  shown: ShownOutput;
  outputPath: string | null;
}): string =>
  [
    '',
    `[hub] This call was returned to you because the command has been idle for ${formatDuration(idleMs)}: its processes used under 1% of a core and wrote no new output.`,
    `THE COMMAND IS STILL RUNNING. The "Exit code 1" in this result comes from the hub returning the call, not from your command. A cd or variable the command would have set later was not applied.`,
    `PID: ${groupId} (the process group the command runs in)`,
    '',
    'Output so far:',
    outputBlock(shown, outputPath),
    '',
    `- Keep waiting: hub-wait --pid ${groupId} (${KEEP_WAITING_OPTIONS}). It shows new output and returns on success, failure, the process ending, or ${formatDuration(idleMs)} more of idleness.`,
    `- Stop it: hub-run --stop ${groupId} (kills the whole process group).`,
    `If hub-wait reports the process idle again, it kills it.`,
  ].join('\n');

export const waitResultText = {
  matchedOk: (pattern: string, path: string, shown: ShownOutput): string =>
    `hub-wait: success: ${path} matched --ok /${pattern}/.\n${outputBlock(shown, path)}`,
  matchedFail: (pattern: string, path: string, shown: ShownOutput): string =>
    `hub-wait: failure: ${path} matched --fail /${pattern}/.\n${outputBlock(shown, path)}`,
  checkPassed: (command: string): string => `hub-wait: success: the check passed: ${command}`,
  finished: (pid: number, shown: ShownOutput | null, path: string | null): string =>
    `hub-wait: process ${pid} has finished (its exit code is not known to hub-wait).${shown === null ? '' : `\nNew output:\n${outputBlock(shown, path)}`}`,
  finishedWithoutOk: (
    pid: number,
    pattern: string,
    shown: ShownOutput | null,
    path: string | null,
  ): string =>
    `hub-wait: failure: process ${pid} has finished and --ok /${pattern}/ never matched.${shown === null ? '' : `\nNew output:\n${outputBlock(shown, path)}`}`,
  idleFirst: ({
    idleMs,
    pid,
    shown,
    path,
  }: {
    idleMs: number;
    pid: number;
    shown: ShownOutput | null;
    path: string | null;
  }): string =>
    [
      `hub-wait: process ${pid} has been idle for ${formatDuration(idleMs)} (under 1% of a core, no new output). It is still running.`,
      ...(shown === null ? [] : ['New output:', outputBlock(shown, path)]),
      `- Keep waiting: hub-wait --pid ${pid} again. If it reports the process idle once more, it kills it.`,
      `- Stop it now: hub-run --stop ${pid}`,
    ].join('\n'),
  idleKilled: ({
    idleMs,
    pid,
    stopped,
    shown,
    path,
  }: {
    idleMs: number;
    pid: number;
    stopped: number;
    shown: ShownOutput | null;
    path: string | null;
  }): string =>
    [
      `hub-wait: process ${pid} was reported idle before and has now been idle for another ${formatDuration(idleMs)}, so hub-wait KILLED it (process group ${pid}, ${stopped} process${stopped === 1 ? '' : 'es'}).`,
      ...(shown === null ? [] : ['Last output:', outputBlock(shown, path)]),
      'Find out why it stopped working before you run it again.',
    ].join('\n'),
  idleNothingToStop: (idleMs: number, what: string): string =>
    `hub-wait: nothing happened for ${formatDuration(idleMs)} while waiting for ${what}. No process is tracked, so nothing was stopped. Call hub-wait again to keep waiting, or find out why it is not happening.`,
  noSuchProcess: (pid: number): string =>
    `hub-wait: no process ${pid} is running (it may have finished already).`,
};

export const stopResultText = {
  stopped: (pid: number, count: number): string =>
    `hub-run: stopped process group ${pid} (${count} process${count === 1 ? '' : 'es'} ended).`,
  nothingRunning: (pid: number): string => `hub-run: nothing is running under ${pid}.`,
  refusedSession: (pid: number): string =>
    `hub-run: ${pid} is part of your own session (the shell running this command or the program that runs you), so it was not stopped.`,
  refusedPid: (value: string): string => `hub-run: "${value}" is not a process id above 1.`,
};

export const HUB_RUN_USAGE = 'usage: hub-run --stop PID   (kills the whole process group of PID)';

export const HUB_WAIT_USAGE = [
  'usage: hub-wait [--pid PID] [--file FILE | --log FILE] [--ok REGEX] [--fail REGEX] [--until COMMAND]',
  '  --pid PID       wait for the process (or process group) PID to end',
  '  --file FILE     watch a file (--log is the same); with --ok/--fail, return when it matches',
  '  --ok REGEX      success when the watched file matches (JavaScript regular expression)',
  '  --fail REGEX    failure when the watched file matches; checked before --ok',
  '  --until COMMAND success when the command (run with sh -c) exits 0; polled every second',
  'Give at least one of --pid, --file/--log, --until. --ok and --fail need a file: --file/--log,',
  'or --pid of a process whose output hub-run returned to you.',
  'Returns on success (exit 0), failure (1), the process ending (0, or 1 when --ok never matched),',
  'idleness (3: still running) or an idle kill (4). Shows output new since the last look.',
].join('\n');
