import { describe, expect, test } from 'bun:test';
import { isJobId, launchCommand, parseJobState, removeJobCommand } from './detachedJob';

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
