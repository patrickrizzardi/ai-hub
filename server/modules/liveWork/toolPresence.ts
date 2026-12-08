import { isAbsolute, relative, resolve } from 'node:path';
import type { PresenceKind } from '../../../shared/validation/LiveWork';
import { hubPathOf } from '../sandbox/worktreeMount';

/*
 * What a tool call of an agent's session says about a file in its worktree (LiveWork.ts presence).
 * Pure: the call's name and input in, the file and whether it is being read or edited out; nothing
 * is read from disk here.
 */

const READING = new Set(['Read', 'NotebookRead']);
const EDITING = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const SEARCHING = new Set(['Grep', 'Glob']);

// Every tool a call of which can be presence; a call of any other name is dropped before any lookup.
export const isPresenceTool = (name: string): boolean =>
  READING.has(name) || EDITING.has(name) || SEARCHING.has(name);

// Tools whose result means a file was written, so the worktree's changes are read again.
export const isWriteTool = (name: string): boolean => EDITING.has(name);

export interface PresenceTarget {
  kind: PresenceKind;
  // the file, absolute, resolved against the worktree's root; not yet checked to be inside it
  absolutePath: string;
  // true when the call is a Grep or a Glob, whose target counts only if it is one regular file
  mustBeSingleFile: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textField = (input: Record<string, unknown>, key: string): string | null => {
  const value = input[key];
  return typeof value === 'string' && value !== '' ? value : null;
};

// A character that makes a Glob pattern name more than one file.
const GLOB_MAGIC = /[*?[\]{}()!]/;

/*
 * The file a call targets, or null when the call is not presence: another tool, an input without a
 * path, a Grep with no `path` (it searches the whole worktree) or a Glob whose pattern can match
 * many files. `root` is the worktree's folder, which a relative path is read against.
 */
export const presenceTargetOf = (
  name: string,
  input: unknown,
  root: string,
): PresenceTarget | null => {
  if (!isRecord(input)) return null;
  if (READING.has(name) || EDITING.has(name)) {
    const path = textField(input, 'file_path') ?? textField(input, 'notebook_path');
    if (path === null) return null;
    return {
      kind: EDITING.has(name) ? 'editing' : 'reading',
      absolutePath: resolve(root, hubPathOf(root, path)),
      mustBeSingleFile: false,
    };
  }
  if (name === 'Grep') {
    const path = textField(input, 'path');
    return path === null
      ? null
      : {
          kind: 'reading',
          absolutePath: resolve(root, hubPathOf(root, path)),
          mustBeSingleFile: true,
        };
  }
  if (name === 'Glob') {
    const pattern = textField(input, 'pattern');
    if (pattern === null || GLOB_MAGIC.test(pattern)) return null;
    const folder = textField(input, 'path') ?? root;
    return {
      kind: 'reading',
      absolutePath: resolve(resolve(root, hubPathOf(root, folder)), hubPathOf(root, pattern)),
      mustBeSingleFile: true,
    };
  }
  return null;
};

/*
 * The path relative to the worktree's root, or null when it is the root itself
 * or outside it. Lexical only: a symlink inside the worktree that points out is the reader's check
 * (confinedRead).
 */
export const insideWorktree = (root: string, absolutePath: string): string | null => {
  const found = relative(root, absolutePath);
  if (found === '' || found === '..' || found.startsWith('../') || isAbsolute(found)) return null;
  return found;
};
