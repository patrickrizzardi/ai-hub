import { describe, expect, test } from 'bun:test';
import { runGitInBackground, runGitUnderLock } from '../modules/git';
import { BACKGROUND_GIT_NICENESS } from '../modules/git/priority';
import { runnerScope, spawnGit } from '../modules/git/repoGitRun';
import type { SpawnSpec } from '../modules/git/git';
import { withProjectLock } from '../modules/worktrees/lock';

const SPEC: SpawnSpec = { args: ['status'], env: {}, timeoutMs: 1000 };

const prefixSeenFor = async (call: () => Promise<unknown>): Promise<Array<string>> => {
  const seen: Array<Array<string>> = [];
  await runnerScope.run(
    async (spec) => {
      seen.push(spec.prefix ?? []);
      return {
        ok: true,
        exitCode: 0,
        timedOut: false,
        stdout: Buffer.alloc(0),
        overflowed: false,
        stderr: '',
      };
    },
    async () => call(),
  );
  return seen[0] ?? [];
};

describe('the hub’s own git priority', () => {
  test('Medium: a background git scan at the server’s priority, or an interactive git starved behind a project lock', async () => {
    const niceArgs = ['-n', String(BACKGROUND_GIT_NICENESS)];
    const interactive = await prefixSeenFor(async () => spawnGit(SPEC));
    const background = await prefixSeenFor(async () =>
      runGitInBackground(async () => spawnGit(SPEC)),
    );
    const backgroundUnderLock = await prefixSeenFor(async () =>
      runGitInBackground(async () => withProjectLock(1, async () => spawnGit(SPEC))),
    );
    const lockedThenBackground = await prefixSeenFor(async () =>
      runGitUnderLock(async () => runGitInBackground(async () => spawnGit(SPEC))),
    );
    expect(interactive).toEqual([]);
    expect(background.slice(1)).toEqual(niceArgs);
    expect(background[0]).toEndWith('nice');
    expect(backgroundUnderLock).toEqual([]);
    expect(lockedThenBackground).toEqual([]);
  });
});
