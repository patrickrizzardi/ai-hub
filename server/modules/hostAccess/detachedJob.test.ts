import { describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isJobId,
  launchCommand,
  parseJobState,
  removeJobCommand,
  statusCommand,
} from './detachedJob';

/*
 * High tier (parser of what a server answers; a value that becomes a path on the server). Bug
 * caught: a status line misread as a result (an exit code from text the job wrote), a job id that
 * is not the hub's own UUID reaching a path (`rm -rf` of the job folder).
 */

const JOB_ID = '6f1c2f3e-5b7a-4c1e-9d2a-0a1b2c3d4e5f';

describe('parseJobState', () => {
  const cases: Array<[string, ReturnType<typeof parseJobState>]> = [
    ['running\n', { kind: 'running' }],
    ['missing\n', { kind: 'missing' }],
    ['lost\n', { kind: 'lost' }],
    ['done 0\n', { kind: 'done', exitCode: 0 }],
    ['done 141\n', { kind: 'done', exitCode: 141 }],
    ['done \n', null],
    ['done -1\n', null],
    ['done 1000\n', null],
    ['done 3 and more', null],
    ['', null],
    ['finished\n', null],
  ];
  test.each(cases)('reads %j', (stdout, expected) => {
    expect(parseJobState(stdout)).toEqual(expected);
  });
});

describe('job ids', () => {
  const notIds = ['', '../x', `${JOB_ID}/..`, JOB_ID.toUpperCase(), `${JOB_ID}; rm -rf ~`, 'j1'];
  test.each(notIds)('%j is not an id, and no command is made for it', (text) => {
    expect(isJobId(text)).toBe(false);
    expect(() => removeJobCommand(text)).toThrow('lowercase UUID');
    expect(() => launchCommand(text, 'true', 100)).toThrow('lowercase UUID');
  });

  test('the hub id is one', () => {
    expect(isJobId(JOB_ID)).toBe(true);
  });
});

describe('statusCommand', () => {
  // High tier (state machine). Bug caught: a job whose runner ends between the status script's
  // look for `done` and its look at the runner's pid reported as lost, so its result is thrown away.
  // The `pid` file is a named pipe, so the script stops there until the test has finished the job.
  test('a job that ends after the script looked for its result is done, not lost', async () => {
    const home = await mkdtemp(join(tmpdir(), 'status-race-'));
    try {
      const job = join(home, '.cache', 'chief-hub-jobs', JOB_ID);
      await mkdir(job, { recursive: true });
      const made = Bun.spawnSync(['mkfifo', join(job, 'pid')]);
      expect(made.exitCode).toBe(0);
      const script = Bun.spawn(['sh', '-c', statusCommand(JOB_ID)], {
        env: { PATH: process.env['PATH'] ?? '', HOME: home },
        stdout: 'pipe',
      });
      const pidFile = await open(join(job, 'pid'), 'w');
      await writeFile(join(job, 'code'), '3\n');
      await writeFile(join(job, 'done'), '');
      const ended = Bun.spawn(['true']);
      await ended.exited;
      await pidFile.writeFile(`${ended.pid}\n`);
      await pidFile.close();
      expect(parseJobState(await new Response(script.stdout).text())).toEqual({
        kind: 'done',
        exitCode: 3,
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
