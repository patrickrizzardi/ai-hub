import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isBranchName } from '../../../shared/validation/Worktree';
import { GitError } from './errors';
import { isSha } from './git';
import { nestedGitIn, ZERO_SHA } from './hubRepo';
import { bare, fail } from './repoGitRun';
import type { Identity } from './repoGitRun';
import { nulList } from './repoGitInspect';

interface FolderScope {
  workTree: string;
  indexFile: string;
  extraConfig: readonly [readonly [string, string]];
}

const withStagedFolder = async <Result>(
  repoDir: string,
  { folder, exclude }: { folder: string; exclude: Array<string> },
  use: (scope: FolderScope) => Promise<Result>,
): Promise<Result> => {
  const scratch = await mkdtemp(join(tmpdir(), 'hub-commit-'));
  try {
    const excludes = join(scratch, 'exclude');
    await writeFile(excludes, exclude.map((pattern) => `${pattern}\n`).join(''));
    const scope: FolderScope = {
      workTree: folder,
      indexFile: join(scratch, 'index'),
      extraConfig: [['core.excludesFile', excludes]],
    };
    const added = await bare(repoDir, ['add', '--all', '--', '.'], { ...scope, writes: true });
    if (!added.ok) fail(`add in ${folder}`, added);
    return await use(scope);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

export const folderLeftOut = async (
  repoDir: string,
  { folder, exclude = [] }: { folder: string; exclude?: Array<string> },
): Promise<Array<string>> =>
  withStagedFolder(repoDir, { folder, exclude }, async (scope) => {
    const others = await bare(
      repoDir,
      ['ls-files', '--others', '--directory', '--no-empty-directory', '-z'],
      scope,
    );
    if (!others.ok) fail(`ls-files in ${folder}`, others);
    return nulList(others.stdout);
  });

export const commitFolder = async (
  repoDir: string,
  {
    folder,
    branch,
    by,
    message,
    exclude = [],
  }: { folder: string; branch: string; by: Identity; message: string; exclude?: Array<string> },
): Promise<string> => {
  if (!isBranchName(branch)) throw new Error(`${branch} is not a branch name the hub accepts`);
  const nested = await nestedGitIn(folder);
  if (nested.length > 0) {
    throw new GitError(
      `${folder} holds nested git repositories, which the hub does not commit: ${nested.join(', ')}.`,
      'worktreeFailed',
    );
  }
  return withStagedFolder(repoDir, { folder, exclude }, async (scope) => {
    const staged = await bare(repoDir, ['ls-files', '--stage', '-z'], scope);
    if (!staged.ok) fail(`ls-files in ${folder}`, staged);
    const gitlinks = nulList(staged.stdout)
      .filter((record) => record.startsWith('160000 '))
      .map((record) => record.slice(record.indexOf('\t') + 1));
    if (gitlinks.length > 0) {
      throw new GitError(
        `${folder} holds nested git repositories, which the hub does not commit: ${gitlinks.join(', ')}.`,
        'worktreeFailed',
      );
    }
    const tree = await bare(repoDir, ['write-tree'], { ...scope, writes: true });
    const treeSha = tree.stdout.toString('utf8').trim();
    if (!tree.ok || !isSha(treeSha)) fail(`write-tree in ${folder}`, tree);
    const made = await bare(repoDir, ['commit-tree', treeSha, '-m', message], {
      by,
      writes: true,
    });
    const head = made.stdout.toString('utf8').trim();
    if (!made.ok || !isSha(head)) fail(`commit-tree in ${repoDir}`, made);
    const set = await bare(repoDir, ['update-ref', `refs/heads/${branch}`, head, ZERO_SHA], {
      writes: true,
    });
    if (!set.ok) fail(`update-ref refs/heads/${branch}`, set);
    return head;
  });
};
