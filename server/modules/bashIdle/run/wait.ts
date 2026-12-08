import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import type { IdleConfig } from './config';
import { createIdleTracker } from './idle';
import { waitResultText } from './messages';
import { fileSize, readOutputFrom } from './output';
import type { ShownOutput } from './output';
import { createPatternWatch } from './patternWatch';
import { readGroupState, readLookOffset, writeGroupState, writeLookOffset } from './state';
import type { GroupState } from './state';
import { stopTree } from './stop';
import { createCpuMeter, readAllProcesses, treeOf } from './tree';
import type { ProcessInfo } from './tree';
import type { WaitArguments } from './waitArguments';

/*
 * hub-wait: waits for a process to end, a file or log to match a pattern, or a check to pass, and
 * returns on whichever comes first: success, failure, the process ending, or idleness (the same
 * rule as the guard, counted from this call's start). It shows the output that is new since the
 * last look. A process group that was reported idle before (the guard's return of a call counts as
 * the first report) is killed by the next idle report, and the result says so; activity seen while
 * waiting starts the count again.
 */

export interface WaitResult {
  exitCode: number;
  text: string;
}

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;
export const EXIT_IDLE = 3;
export const EXIT_IDLE_KILLED = 4;

const CHECK_TIMEOUT_MS = 30_000;
const POLL_CEILING_MS = 1000;
const CPU_WINDOW_MS = 30_000;
const NO_OUTPUT: ShownOutput = { text: '', omittedBytes: 0, size: 0 };

// True when `check` (run with sh -c) exits 0 within its time limit.
const checkPasses = (check: string): boolean =>
  spawnSync('sh', ['-c', check], { stdio: 'ignore', timeout: CHECK_TIMEOUT_MS }).status === 0;

// What is new in `path` since hub-wait last showed it, remembered as shown; null when there is no path.
const showNew = (stateDir: string, path: string | null): ShownOutput | null => {
  if (path === null) return null;
  const shown = readOutputFrom(path, readLookOffset(stateDir, path) ?? 0);
  writeLookOffset(stateDir, path, shown.size);
  return shown;
};

const describeTarget = ({ pid, file, until }: WaitArguments): string =>
  [
    pid === null ? null : `process ${pid}`,
    file === null ? null : `${file} to match`,
    until === null ? null : `the check to pass: ${until}`,
  ]
    .filter((part) => part !== null)
    .join(' and ');

interface WaitContext {
  wait: WaitArguments;
  config: IdleConfig;
  groupState: GroupState | null;
  // the file whose output is shown and whose patterns are read
  shownPath: string | null;
}

// The result once the wait is settled by a pattern, a passing check or the process ending; else null.
const settledResult = (
  { wait, config, groupState, shownPath }: WaitContext,
  outcome: 'ok' | 'fail' | null,
  members: ReadonlyArray<ProcessInfo>,
  sawProcess: boolean,
): WaitResult | null => {
  if (shownPath !== null && outcome === 'fail') {
    const shown = showNew(config.stateDir, shownPath) ?? NO_OUTPUT;
    return {
      exitCode: EXIT_FAILED,
      text: waitResultText.matchedFail(wait.fail?.source ?? '', shownPath, shown),
    };
  }
  if (shownPath !== null && outcome === 'ok') {
    const shown = showNew(config.stateDir, shownPath) ?? NO_OUTPUT;
    return {
      exitCode: EXIT_OK,
      text: waitResultText.matchedOk(wait.ok?.source ?? '', shownPath, shown),
    };
  }
  if (wait.until !== null && checkPasses(wait.until)) {
    return { exitCode: EXIT_OK, text: waitResultText.checkPassed(wait.until) };
  }
  if (wait.pid === null || members.length > 0) return null;
  if (!sawProcess && groupState === null) {
    return { exitCode: EXIT_FAILED, text: waitResultText.noSuchProcess(wait.pid) };
  }
  const shown = showNew(config.stateDir, shownPath);
  if (wait.ok !== null) {
    return {
      exitCode: EXIT_FAILED,
      text: waitResultText.finishedWithoutOk(wait.pid, wait.ok.source, shown, shownPath),
    };
  }
  return { exitCode: EXIT_OK, text: waitResultText.finished(wait.pid, shown, shownPath) };
};

// The idle result; a process group already reported idle once is killed by this second report.
const idleResult = async (
  { wait, config, groupState, shownPath }: WaitContext,
  idleMs: number,
  reportsBefore: number,
): Promise<WaitResult> => {
  const shown = showNew(config.stateDir, shownPath);
  const { pid } = wait;
  if (pid === null) {
    return {
      exitCode: EXIT_IDLE,
      text: waitResultText.idleNothingToStop(idleMs, describeTarget(wait)),
    };
  }
  const outputFile = groupState?.outputFile ?? null;
  writeGroupState(config.stateDir, pid, { idleReports: reportsBefore + 1, outputFile });
  if (reportsBefore === 0) {
    return {
      exitCode: EXIT_IDLE,
      text: waitResultText.idleFirst({ idleMs, pid, shown, path: shownPath }),
    };
  }
  const stop = await stopTree(pid, config);
  return {
    exitCode: EXIT_IDLE_KILLED,
    text: waitResultText.idleKilled({
      idleMs,
      pid,
      stopped: stop.kind === 'stopped' ? stop.stopped : 0,
      shown,
      path: shownPath,
    }),
  };
};

// The summed size of the files whose growth counts as output, or null when none can be measured.
const outputSize = (paths: ReadonlyArray<string>): number | null => {
  const sizes = paths.map(fileSize).filter((size) => size !== null);
  return sizes.length === 0 ? null : sizes.reduce((total, size) => total + size, 0);
};

// What the wait starts from: the process group's remembered state and the file it shows.
const startOf = (wait: WaitArguments, config: IdleConfig): WaitContext => {
  const groupState = wait.pid === null ? null : readGroupState(config.stateDir, wait.pid);
  // a process whose call the guard returned has its output in a file the guard recorded
  return { wait, config, groupState, shownPath: wait.file ?? groupState?.outputFile ?? null };
};

// Starts the count of idle reports again once a process shows life.
const forgetReports = ({ wait, config, groupState }: WaitContext): void => {
  if (wait.pid === null) return;
  writeGroupState(config.stateDir, wait.pid, {
    idleReports: 0,
    outputFile: groupState?.outputFile ?? null,
  });
};

/*
 * Runs one wait. O(processes) time per poll; the output shown is capped (output.ts), so memory is
 * bounded however large the files are.
 */
export const runWait = async (wait: WaitArguments, config: IdleConfig): Promise<WaitResult> => {
  const context = startOf(wait, config);
  const { groupState, shownPath } = context;
  if ((wait.ok !== null || wait.fail !== null) && shownPath === null) {
    return {
      exitCode: EXIT_USAGE,
      text: 'hub-wait: --ok and --fail need a file to read: add --file FILE (or --log FILE), or give a --pid whose call hub-run returned to you',
    };
  }
  const outputPaths = [wait.file, groupState?.outputFile].filter(
    (path) => path !== null && path !== undefined,
  );
  const patterns = createPatternWatch(shownPath, wait.ok, wait.fail);
  const meter = createCpuMeter();
  const tracker = createIdleTracker({
    startMs: Date.now(),
    cpuPercent: config.cpuPercent,
    windowMs: Math.max(2 * config.pollMs, Math.min(config.idleMs, CPU_WINDOW_MS)),
  });
  let reports = groupState?.idleReports ?? 0;
  let sawProcess = false;

  for (;;) {
    const members = wait.pid === null ? [] : treeOf(wait.pid, readAllProcesses(), [process.pid]);
    sawProcess ||= members.length > 0;
    const settled = settledResult(context, patterns.look(), members, sawProcess);
    if (settled !== null) return settled;
    const { idleMs, active } = tracker.observe({
      nowMs: Date.now(),
      cpuMsTotal: meter.add(members),
      outputBytes: outputSize(outputPaths),
    });
    if (active && reports > 0) {
      // life since the last report: the next idle report is a first one again
      reports = 0;
      forgetReports(context);
    }
    if (idleMs >= config.idleMs) return idleResult(context, idleMs, reports);
    await sleep(Math.min(POLL_CEILING_MS, config.pollMs));
  }
};
