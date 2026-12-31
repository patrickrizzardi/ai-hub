import { mkdtempSync, rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../modules/sandbox/removeTree';

export interface TempDirs {
  make: (prefix: string, parent?: string) => Promise<string>;
  makeSync: (prefix: string, parent?: string) => string;
  removeAll: () => Promise<void>;
}

export const tempDirs = (): TempDirs => {
  const made = new Set<string>();
  return {
    make: async (prefix, parent = tmpdir()) => {
      const directory = await mkdtemp(join(parent, prefix));
      made.add(directory);
      return directory;
    },
    makeSync: (prefix, parent = tmpdir()) => {
      const directory = mkdtempSync(join(parent, prefix));
      made.add(directory);
      return directory;
    },
    removeAll: async () => {
      const everyDirectory = [...made];
      made.clear();
      const directories = everyDirectory.filter(
        (directory) =>
          !everyDirectory.some((other) => other !== directory && directory.startsWith(`${other}/`)),
      );
      const outcomes = await Promise.allSettled(
        directories.map(async (directory) => removeTree(directory)),
      );
      const failed = outcomes.filter((outcome) => outcome.status === 'rejected');
      if (failed.length > 0) {
        throw new AggregateError(
          failed.map((outcome) => outcome.reason as unknown),
          `removing ${failed.length} of ${directories.length} temporary directories failed`,
        );
      }
    },
  };
};

export const withTempDir = async <Result>(
  prefix: string,
  use: (directory: string) => Promise<Result>,
): Promise<Result> => {
  const directories = tempDirs();
  try {
    return await use(await directories.make(prefix));
  } finally {
    await directories.removeAll();
  }
};

export const withTempDirSync = <Result>(
  prefix: string,
  use: (directory: string) => Result,
): Result => {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  try {
    return use(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};
