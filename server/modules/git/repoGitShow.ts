import { bare, fail } from './repoGitRun';

/*
 * One commit read from the hub's bare repository by its full sha (repoGit.ts commitInfo and
 * commitDiff): who wrote it, when, its whole message, and its diff. The sha comes from tipOf, never
 * from the agent, so nothing the agent typed reaches git as an option; paths follow `--` and are
 * literal (GIT_LITERAL_PATHSPECS). Read-only, on the hardened bare path: no external diff driver, no
 * text conversion, submodules ignored, as git diff in a worktree is read.
 */

export interface CommitInfo {
  author: string;
  // ISO 8601
  date: string;
  // the whole message: subject line, blank line, body; trimmed
  message: string;
}

/*
 * O(message) time and memory. -z ends the header with a NUL no message can hold, and the message is
 * the last field, so a message holding a unit separator stays whole.
 */
export const commitInfo = async (repoDir: string, sha: string): Promise<CommitInfo> => {
  const result = await bare(repoDir, [
    'log',
    '-1',
    '-z',
    '--no-color',
    '--format=%an%x1f%aI%x1f%B',
    sha,
    '--',
  ]);
  if (!result.ok) fail(`log -1 in ${repoDir}`, result);
  const [author = '', date = '', ...message] = result.stdout
    .toString('utf8')
    .replace(/\0$/u, '')
    .split('\x1f');
  return { author, date, message: message.join('\x1f').trim() };
};

/*
 * The commit's diff against its parent (a merge shows git's combined diff), a stat first, limited to
 * `paths` when given. O(cap) memory: git is stopped once it has written more than `cap` bytes, and
 * `truncated` says so.
 */
export const commitDiff = async (
  repoDir: string,
  sha: string,
  { paths, cap }: { paths: Array<string>; cap: number },
): Promise<{ text: string; truncated: boolean }> => {
  const result = await bare(
    repoDir,
    [
      'show',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=all',
      '--stat',
      '--patch',
      '--format=',
      sha,
      '--',
      ...paths,
    ],
    { cap },
  );
  if (!result.ok && !result.overflowed) fail(`show in ${repoDir}`, result);
  return { text: result.stdout.toString('utf8').trim(), truncated: result.overflowed };
};
