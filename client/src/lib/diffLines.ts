import type { PlainDiffChange } from '@/components/ui/DiffRows';

export interface DiffLine {
  readonly change: PlainDiffChange;
  /** The line without its sign: a removed or added line loses its - or +, a context line its one leading space. */
  readonly text: string;
}

const FILE_HEADER_PREFIXES = ['diff --git', '---', '+++', 'index ', '\\ No newline'];

/**
 * Sorts one line of unified-diff text into the kind that decides how it is drawn. Headers are
 * checked before signs, so `---` and `+++` are file headers, not a removed and an added line.
 * O(n) time in the line's length.
 */
export const classifyDiffLine = (line: string): DiffLine => {
  if (line.startsWith('@@')) {
    return { change: 'hunk', text: line };
  }
  if (FILE_HEADER_PREFIXES.some((prefix) => line.startsWith(prefix))) {
    return { change: 'file', text: line };
  }
  if (line.startsWith('-')) {
    return { change: 'removed', text: line.slice(1) };
  }
  if (line.startsWith('+')) {
    return { change: 'added', text: line.slice(1) };
  }
  return { change: 'same', text: line.startsWith(' ') ? line.slice(1) : line };
};

/** O(n) time and memory in the text's length. */
export const parseDiff = (text: string): ReadonlyArray<DiffLine> =>
  text.split('\n').map(classifyDiffLine);
