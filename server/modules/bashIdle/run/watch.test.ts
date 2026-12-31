import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { shellQuote } from '../../hostAccess/shellQuote';
import { GUARD_LINE } from '../hook';
import { installIdleScripts } from '../launch';
import { readAllProcesses, treeOf } from './tree';

/*
 * The idle watch against real processes, with its five minutes shrunk to 0.3 s through the
 * environment (config.ts). A "call" is started the way the CLI starts one: a bash -c that leads its
 * own session and process group, its output in a file, running `eval '<command>'`.
 */

let rigDir = '';
let binDir = '';
let call = 0;
const startedGroups: Array<number> = [];

const environment = (): Record<string, string> => ({
  ...(process.env as Record<string, string>),
  PATH: `${binDir}:${process.env['PATH'] ?? ''}`,
  TMPDIR: rigDir,
  HUB_IDLE_STATE_DIR: join(rigDir, 'state'),
  HUB_IDLE_SECONDS: '0.3',
  HUB_IDLE_POLL_MS: '50',
  HUB_IDLE_STOP_GRACE_MS: '300',
});

beforeEach(() => {
  rigDir = mkdtempSync(join(tmpdir(), 'hub-idle-test-'));
  binDir = installIdleScripts(rigDir, rigDir);
  mkdirSync(join(rigDir, 'sub'));
});

afterEach(() => {
  for (const group of startedGroups.splice(0)) {
    try {
      process.kill(-group, 'SIGKILL');
    } catch {
      // already gone
    }
  }
  rmSync(rigDir, { recursive: true, force: true });
});

interface StartedCall {
  pid: number;
  outputPath: string;
  output: () => string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

const startCall = (command: string, guarded: boolean): StartedCall => {
  call += 1;
  const outputPath = join(rigDir, `call-${call}.output`);
  const descriptor = openSync(outputPath, 'w');
  const text = guarded ? `${GUARD_LINE}\n${command}` : command;
  const child = spawn(
    'bash',
    ['-c', `eval ${shellQuote(text)} && pwd -P >| ${join(rigDir, `cwd-${call}`)}`],
    {
      cwd: rigDir,
      env: environment(),
      detached: true,
      stdio: ['ignore', descriptor, descriptor],
    },
  );
  closeSync(descriptor);
  const pid = child.pid ?? 0;
  startedGroups.push(pid);
  return {
    pid,
    outputPath,
    output: () => readFileSync(outputPath, 'utf8'),
    exited: new Promise((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal })),
    ),
  };
};

// Fails the test, naming what was awaited, instead of hanging until the suite's time limit.
const within = async <T>(what: string, promise: Promise<T>, ms = 2000): Promise<T> =>
  Promise.race([
    promise,
    sleep(ms).then((): never => {
      throw new Error(`${what} did not happen within ${ms} ms`);
    }),
  ]);

const runHub = async (program: 'hub-run' | 'hub-wait', args: Array<string>) => {
  const child = Bun.spawn([join(binDir, program), ...args], {
    env: environment(),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    child.stdout.text(),
    child.stderr.text(),
    child.exited,
  ]);
  return { code, text: stdout + stderr };
};

const liveProcessesOf = (groupId: number): number => treeOf(groupId, readAllProcesses()).length;

const STUCK_SCRIPT = 'setInterval(() => {}, 1000);';

describe('the idle watch on real processes', () => {
  // High tier (kills processes). Bug caught: the live case, a script whose open handle keeps it
  // alive at 0.5% CPU, freezing a Bash call for 30 minutes; a call returned but its process killed
  // along with it; hub-wait's second idle report not killing it, or the first one doing so.
  test('a script with an open handle returns the call with the nudge and stays alive; hub-wait kills it on the second idle report', async () => {
    const script = join(rigDir, 'stuck.js');
    writeFileSync(script, STUCK_SCRIPT);
    const started = startCall(`bun ${shellQuote(script)} | tail -2`, true);

    const { signal } = await within('the call to return', started.exited);
    expect(signal).toBe('SIGKILL');
    expect(started.output()).toContain('THE COMMAND IS STILL RUNNING');
    expect(started.output()).toContain(`PID: ${started.pid}`);
    expect(started.output()).toContain(`hub-wait --pid ${started.pid}`);
    expect(started.output()).toContain(`hub-run --stop ${started.pid}`);
    expect(liveProcessesOf(started.pid)).toBeGreaterThan(0);

    const waited = await within(
      'hub-wait to report',
      runHub('hub-wait', ['--pid', String(started.pid)]),
    );
    expect(waited.code).toBe(4);
    expect(waited.text).toContain('KILLED');
    expect(liveProcessesOf(started.pid)).toBe(0);
  });

  test('a process never reported idle gets a report and lives; the next report kills it', async () => {
    const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    const pid = child.pid ?? 0;
    startedGroups.push(pid);

    const first = await within('the first report', runHub('hub-wait', ['--pid', String(pid)]));
    expect(first.code).toBe(3);
    expect(first.text).toContain('still running');
    expect(liveProcessesOf(pid)).toBe(1);

    const second = await within('the second report', runHub('hub-wait', ['--pid', String(pid)]));
    expect(second.code).toBe(4);
    expect(liveProcessesOf(pid)).toBe(0);
  });

  // High tier. Bug caught: a command that uses CPU but prints nothing (output piped into tail) being
  // returned as idle, which would hand an agent a working build as stuck; also the same command
  // under `timeout`, which moves it to a process group of its own while the call still waits on it.
  test.each([
    ['piped into tail', (script: string) => `bun ${shellQuote(script)} | tail -1; echo finished`],
    [
      'run under timeout',
      (script: string) => `timeout 10 bun ${shellQuote(script)}; echo finished`,
    ],
  ])(
    'a command busy past the idle time with no output is not returned: %s',
    async (_name, commandFor) => {
      const script = join(rigDir, 'busy.js');
      writeFileSync(script, 'const end = Date.now() + 900; while (Date.now() < end) {}');
      const started = startCall(commandFor(script), true);

      const { code, signal } = await within('the command to finish', started.exited);
      expect({ code, signal }).toEqual({ code: 0, signal: null });
      expect(started.output()).toBe('finished\n');
    },
  );

  // High tier (kills processes). Bug caught: the live incident, a call stuck on a hung foreground
  // command never returned because a server it started with setsid kept working and counted as the
  // call's activity; the detached process must also survive the return.
  test('a busy process the call detached with setsid does not keep a call stuck on a silent foreground command alive', async () => {
    const pidFile = join(rigDir, 'detached.pid');
    const script = join(rigDir, 'detached-busy.js');
    writeFileSync(
      script,
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
while (true) {}`,
    );
    const started = startCall(
      `setsid bun ${shellQuote(script)} > /dev/null 2>&1 < /dev/null &\nsleep 60`,
      true,
    );

    const { signal } = await within('the call to return', started.exited, 4000);
    expect(signal).toBe('SIGKILL');
    expect(started.output()).toContain('THE COMMAND IS STILL RUNNING');
    const detachedPid = Number(readFileSync(pidFile, 'utf8'));
    startedGroups.push(detachedPid);
    expect(() => process.kill(detachedPid, 0)).not.toThrow();
  });

  // High tier (kills processes). Bug caught: an old idle report outliving the process's activity, so
  // a process that worked after being reported idle is killed by its next idle report instead of
  // being reported as a first one again (forgetReports in wait.ts).
  test('activity seen during a hub-wait starts the count of idle reports again', async () => {
    const releaseFile = join(rigDir, 'release');
    const script = join(rigDir, 'spin-then-idle.js');
    writeFileSync(
      script,
      `const { existsSync } = require('node:fs');
while (!existsSync(${JSON.stringify(releaseFile)})) {}
setInterval(() => {}, 1000);`,
    );
    const child = spawn('bun', [script], { detached: true, stdio: 'ignore' });
    const pid = child.pid ?? 0;
    startedGroups.push(pid);
    const stateFile = join(rigDir, 'state', `group-${pid}.json`);
    mkdirSync(join(rigDir, 'state'));
    writeFileSync(stateFile, JSON.stringify({ idleReports: 1, outputFile: null }));

    const waiting = runHub('hub-wait', ['--pid', String(pid)]);
    // hub-wait rewrites the state file with a count of 0 once it has seen the process busy
    await within(
      'hub-wait to see the process busy',
      (async () => {
        while (JSON.parse(readFileSync(stateFile, 'utf8')).idleReports !== 0) await sleep(10);
      })(),
    );
    writeFileSync(releaseFile, '');

    const result = await within('the idle report', waiting);
    expect(result.code).toBe(3);
    expect(liveProcessesOf(pid)).toBeGreaterThan(0);
  });

  // High tier (kills processes). Bug caught: --stop leaving part of the tree running (a child that
  // started its own session), or stopping the agent's own session.
  test('hub-run --stop ends the whole tree, a descendant in a session of its own included, and refuses its own session', async () => {
    const started = startCall('sleep 60 & setsid sleep 61 & sleep 62 & wait', false);
    await within(
      'the tree to be up',
      (async () => {
        while (liveProcessesOf(started.pid) < 4) await sleep(10);
      })(),
    );

    const stopped = await runHub('hub-run', ['--stop', String(started.pid)]);
    expect(stopped.code).toBe(0);
    expect(stopped.text).toContain(`stopped process group ${started.pid}`);
    expect(liveProcessesOf(started.pid)).toBe(0);

    const ownSession = await runHub('hub-run', ['--stop', String(process.pid)]);
    expect(ownSession.code).toBe(2);
    expect(ownSession.text).toContain('part of your own session');
    expect((await runHub('hub-run', ['--stop', '1'])).code).toBe(2);
  });

  test.each([
    ['output and errors', 'echo out; echo err >&2'],
    ['a failing command', 'echo before; false'],
    ['an explicit exit code', 'echo x; exit 3'],
    ['cd', 'cd sub && pwd'],
  ])(
    'Medium: %s are as without the guard (bug: the guard line changing what a command prints, its exit code or the directory the shell ends in (the CLI carries the directory into the next call from it).)',
    async (_name, command) => {
      const plain = startCall(command, false);
      const guarded = startCall(command, true);
      const [plainEnd, guardedEnd] = await Promise.all([
        within('the plain call', plain.exited),
        within('the guarded call', guarded.exited),
      ]);
      expect(guardedEnd).toEqual(plainEnd);
      expect(guarded.output()).toBe(plain.output());
      if (command.startsWith('cd')) {
        expect(readFileSync(join(rigDir, `cwd-${call}`), 'utf8').trim()).toBe(join(rigDir, 'sub'));
      }
    },
  );
});

describe('hub-wait', () => {
  const logPath = (): string => join(rigDir, 'job.log');

  // Medium tier. Bug caught: a wait that does not return on the markers it was given (fail before
  // ok), on a check that passes, or on a mistake in its arguments, which would leave the agent
  // waiting on nothing.
  test.each<[string, string | null, (path: string) => Array<string>, number, string]>([
    [
      'the ok pattern',
      'build DONE\n',
      (path) => ['--log', path, '--ok', 'DONE', '--fail', 'ERROR'],
      0,
      'success',
    ],
    [
      'the fail pattern',
      'ERROR: x\n',
      (path) => ['--file', path, '--ok', 'DONE', '--fail', 'ERROR'],
      1,
      'failure',
    ],
    [
      'fail winning over ok',
      'DONE\nERROR\n',
      (path) => ['--log', path, '--ok', 'DONE', '--fail', 'ERROR'],
      1,
      'failure',
    ],
    ['a check that passes', null, () => ['--until', 'test -d /'], 0, 'the check passed'],
    ['a process that does not exist', null, () => ['--pid', '2147483000'], 1, 'no process'],
    [
      '--ok with nothing to read',
      null,
      () => ['--ok', 'DONE', '--until', 'true'],
      2,
      'need a file',
    ],
    [
      'a bad regular expression',
      'x\n',
      (path) => ['--log', path, '--ok', '('],
      2,
      'not a valid regular expression',
    ],
    ['no arguments', null, () => [], 2, 'usage'],
  ])('%s', async (_name, logContent, argumentsFor, expectedCode, expectedText) => {
    if (logContent !== null) writeFileSync(logPath(), logContent);
    const { code, text } = await within('hub-wait', runHub('hub-wait', argumentsFor(logPath())));
    expect(code).toBe(expectedCode);
    expect(text).toContain(expectedText);
  });

  // Bug caught: output shown again on every look (an agent re-reading a whole log each time).
  test('shows only the output that is new since the last look', async () => {
    writeFileSync(logPath(), 'line one DONE\n');
    const first = await runHub('hub-wait', ['--log', logPath(), '--ok', 'DONE']);
    expect(first.text).toContain('line one');
    appendFileSync(logPath(), 'line two\n');
    const second = await runHub('hub-wait', ['--log', logPath(), '--ok', 'DONE']);
    expect(second.text).toContain('line two');
    expect(second.text).not.toContain('line one');
  });
});
