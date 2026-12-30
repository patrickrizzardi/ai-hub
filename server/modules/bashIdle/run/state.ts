import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * What the idle watch remembers between its own runs, as small JSON files in the state directory
 * (in the sandbox's /tmp, so it goes with the run): per process group how many idle reports it has
 * had and where its command's output is, and per watched file how far hub-wait has shown it.
 */

export interface GroupState {
  // how many times this process group was reported idle without showing activity since
  idleReports: number;
  // the file the command's output goes to, when known
  outputFile: string | null;
}

const isGroupState = (value: unknown): value is GroupState =>
  typeof value === 'object' &&
  value !== null &&
  'idleReports' in value &&
  typeof value.idleReports === 'number' &&
  'outputFile' in value &&
  (value.outputFile === null || typeof value.outputFile === 'string');

const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

const writeJson = (stateDir: string, name: string, value: unknown): void => {
  mkdirSync(stateDir, { recursive: true });
  const target = join(stateDir, name);
  // written beside and renamed, so a reader never sees half a file
  const partial = `${target}.${process.pid}.partial`;
  writeFileSync(partial, JSON.stringify(value));
  renameSync(partial, target);
};

// The parsed file, or null when there is none; a file that is there but unreadable throws.
const readJson = (stateDir: string, name: string): unknown => {
  try {
    return JSON.parse(readFileSync(join(stateDir, name), 'utf8')) as unknown;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
};

const groupFile = (groupId: number): string => `group-${groupId}.json`;

export const readGroupState = (stateDir: string, groupId: number): GroupState | null => {
  const value = readJson(stateDir, groupFile(groupId));
  if (value === null) return null;
  if (!isGroupState(value)) {
    throw new Error(`The state file for process group ${groupId} is damaged`);
  }
  return value;
};

export const writeGroupState = (stateDir: string, groupId: number, state: GroupState): void => {
  writeJson(stateDir, groupFile(groupId), state);
};

const lookFile = (path: string): string =>
  `look-${createHash('sha256').update(path).digest('hex').slice(0, 24)}.json`;

// How many bytes of `path` hub-wait has shown, or null when it has shown none.
export const readLookOffset = (stateDir: string, path: string): number | null => {
  const value = readJson(stateDir, lookFile(path));
  if (value === null) return null;
  if (typeof value !== 'object' || !('offset' in value) || typeof value.offset !== 'number') {
    throw new Error(`The state file for ${path} is damaged`);
  }
  return value.offset;
};

export const writeLookOffset = (stateDir: string, path: string, offset: number): void => {
  writeJson(stateDir, lookFile(path), { offset });
};
