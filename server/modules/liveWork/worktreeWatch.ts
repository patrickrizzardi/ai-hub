import { existsSync, lstatSync, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { WatchHandlers } from '../eventWork';
import { folderIsIgnored, foldersGitSees } from '../git';

const MAX_WATCHED_FOLDERS = 5_000;

export const watchWorktreeFolders = async (
  repoDir: string,
  worktreePath: string,
  handlers: WatchHandlers,
): Promise<() => void> => {
  const watchers = new Map<string, FSWatcher>();
  let closed = false;
  let troubled = false;

  const trouble = (why: string): void => {
    if (closed || troubled) return;
    troubled = true;
    handlers.onTrouble(why);
  };

  const closeFolder = (folder: string): void => {
    watchers.get(folder)?.close();
    watchers.delete(folder);
  };

  const armFolder = (folder: string): void => {
    if (closed || watchers.has(folder)) return;
    if (watchers.size >= MAX_WATCHED_FOLDERS) {
      trouble(`more than ${MAX_WATCHED_FOLDERS} folders to watch in ${worktreePath}`);
      return;
    }
    try {
      const watcher = watch(join(worktreePath, folder), { persistent: false }, (kind, name) => {
        handlers.onChange();
        if (kind === 'rename' && typeof name === 'string') considerEntry(folder, name);
      });
      watcher.on('error', (error) => {
        closeFolder(folder);
        if (existsSync(join(worktreePath, folder))) {
          trouble(`the watch of ${join(worktreePath, folder)} failed: ${error.message}`);
        }
      });
      watchers.set(folder, watcher);
    } catch (error) {
      trouble(
        `the watch of ${join(worktreePath, folder)} could not be armed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const armNewTree = async (folder: string): Promise<void> => {
    if (closed || watchers.has(folder) || (await folderIsIgnored(repoDir, worktreePath, folder))) {
      return;
    }
    armFolder(folder);
    const entries = await readdir(join(worktreePath, folder), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== '.git') {
        await armNewTree(folder === '.' ? entry.name : join(folder, entry.name));
      }
    }
  };

  const considerEntry = (folder: string, name: string): void => {
    const entry = folder === '.' ? name : join(folder, name);
    if (name === '.git') return;
    const stats = lstatSync(join(worktreePath, entry), { throwIfNoEntry: false });
    if (stats === undefined) {
      for (const watched of [...watchers.keys()]) {
        if (watched === entry || watched.startsWith(`${entry}/`)) closeFolder(watched);
      }
      return;
    }
    if (!stats.isDirectory() || watchers.has(entry)) return;
    armNewTree(entry).catch((error: unknown) => {
      trouble(
        `the new folder ${entry} could not be watched: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  };

  for (const folder of await foldersGitSees(repoDir, worktreePath)) armFolder(folder);
  return () => {
    closed = true;
    for (const folder of [...watchers.keys()]) closeFolder(folder);
  };
};
