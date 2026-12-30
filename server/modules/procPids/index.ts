import { readdirSync } from 'node:fs';
import { readdir } from 'node:fs/promises';

const isPidName = (name: string): boolean => /^\d+$/.test(name);

export const listPids = async (procRoot = '/proc'): Promise<Array<number>> =>
  (await readdir(procRoot)).filter(isPidName).map(Number);

export const listPidsSync = (procRoot = '/proc'): Array<number> =>
  readdirSync(procRoot).filter(isPidName).map(Number);
