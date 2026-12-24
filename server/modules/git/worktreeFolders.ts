import { dirname } from 'node:path';
import { local, localOk } from './repoGitRun';

const foldersAbove = (folder: string): Array<string> => {
  const folders: Array<string> = [];
  for (let current = folder; current !== '.'; current = dirname(current)) folders.push(current);
  return folders;
};

export const foldersGitSees = async (
  repoDir: string,
  worktreePath: string,
): Promise<Set<string>> => {
  const listing = await localOk({
    repoDir,
    path: worktreePath,
    args: ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  });
  const folders = new Set<string>(['.']);
  for (const file of listing.toString('utf8').split('\0')) {
    if (file === '') continue;
    for (const folder of foldersAbove(dirname(file))) folders.add(folder);
  }
  return folders;
};

export const folderIsIgnored = async (
  repoDir: string,
  worktreePath: string,
  folder: string,
): Promise<boolean> =>
  (await local({ repoDir, path: worktreePath, args: ['check-ignore', '-q', '--no-index', folder] }))
    .ok;
