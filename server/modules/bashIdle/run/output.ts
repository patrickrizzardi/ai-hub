import { closeSync, openSync, readSync, statSync } from 'node:fs';

// The most of a file's output one message shows; the rest is named by its path.
export const SHOWN_OUTPUT_BYTES = 4000;

// The size of a regular file, or null when the path is not one (a pipe, a missing file).
export const fileSize = (path: string): number | null => {
  try {
    const stats = statSync(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
};

export interface ShownOutput {
  text: string;
  // bytes before `text` that were left out because there were too many
  omittedBytes: number;
  // the file's size when it was read
  size: number;
}

/*
 * What `path` holds from byte `from` on, at most SHOWN_OUTPUT_BYTES of it: when there is more, the
 * end of it, starting at a whole line. O(SHOWN_OUTPUT_BYTES) time and memory, however large the file.
 */
export const readOutputFrom = (path: string, from: number): ShownOutput => {
  const size = fileSize(path);
  if (size === null) return { text: '', omittedBytes: 0, size: 0 };
  const start = Math.max(from, size - SHOWN_OUTPUT_BYTES, 0);
  const buffer = Buffer.alloc(Math.max(0, size - start));
  const handle = openSync(path, 'r');
  try {
    readSync(handle, buffer, 0, buffer.length, start);
  } finally {
    closeSync(handle);
  }
  const clipped = start > from;
  const text = buffer.toString('utf8');
  const firstLineEnd = text.indexOf('\n');
  const wholeLines = clipped && firstLineEnd >= 0 ? text.slice(firstLineEnd + 1) : text;
  return {
    text: wholeLines,
    omittedBytes: clipped ? size - Buffer.byteLength(wholeLines) - from : 0,
    size,
  };
};

// The most of a file a pattern is tried on: the end of it, when it is larger.
const MATCHED_BYTES = 8 * 1024 * 1024;

// The file's end, up to MATCHED_BYTES, for a pattern to be tried on; '' when there is no such file.
export const readTextForMatching = (path: string): string => {
  const size = fileSize(path);
  if (size === null) return '';
  const start = Math.max(0, size - MATCHED_BYTES);
  const buffer = Buffer.alloc(size - start);
  const handle = openSync(path, 'r');
  try {
    readSync(handle, buffer, 0, buffer.length, start);
  } finally {
    closeSync(handle);
  }
  return buffer.toString('utf8');
};
