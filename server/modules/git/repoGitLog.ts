import { GitError } from './errors';
import type { LogEntry } from './repoGit';
import { fail, LIST_CAP, local } from './repoGitRun';

/*
 * The last `limit` commits of the worktree's HEAD. -z ends each commit with NUL, which no commit
 * message can hold, so a body holding any other control character cannot split a record; the body is
 * the last field, so a unit separator inside it stays in it. O(limit) time and memory.
 */
export const log = async (
  repoDir: string,
  path: string,
  limit: number,
  { bodies = false }: { bodies?: boolean } = {},
): Promise<Array<LogEntry>> => {
  const result = await local({
    repoDir,
    path,
    args: [
      'log',
      '--no-color',
      '-z',
      `--max-count=${Math.max(1, Math.floor(limit))}`,
      `--format=%H%x1f%an%x1f%aI%x1f%s${bodies ? '%x1f%b' : ''}`,
      'HEAD',
      '--',
    ],
  });
  if (result.overflowed) {
    throw new GitError(
      `The messages of those commits are longer than the ${LIST_CAP / 1024 / 1024} MiB the hub reads at once. Ask for fewer commits (a lower limit).`,
      'worktreeFailed',
    );
  }
  if (!result.ok) {
    // a branch with no commit has no log; anything else is a failure, not an empty log
    if (/does not have any commits|bad default revision|unknown revision/.test(result.stderr)) {
      return [];
    }
    fail(`log in ${path}`, result);
  }
  return result.stdout
    .toString('utf8')
    .split('\0')
    .map((record) => record.trim())
    .filter((record) => record !== '')
    .map((record) => {
      const [sha = '', author = '', date = '', subject = '', ...body] = record.split('\x1f');
      return { sha, author, date, subject, body: body.join('\x1f').trim() };
    });
};
