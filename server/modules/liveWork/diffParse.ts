import type { ChangedFileStatus } from '../../../shared/validation/LiveWork';
import type { CollidingFile } from './collisions';
import { baseRangeOfHunk, normalizeRanges, parseHunkHeader } from './ranges';
import type { LineRange } from './ranges';

/*
 * Parsers for the two reads of git's diff the live work data is made from (worktreeChanges.ts).
 * Pure: they take git's output text and return what it says.
 *
 *  - parseAddedDeleted reads `git diff --raw --numstat -z --diff-filter=AD`: the added and deleted
 *    files with their line counts, whose contents the patch read leaves out so a huge generated
 *    file costs nothing.
 *  - parsePatch reads `git diff -U0 --diff-filter=ad`: every other changed file with its hunks.
 */

// A changed file; `binary` is set when git calls it binary, with counts 0 and no ranges.
export type DiffedFile = CollidingFile;

const SIMPLE_ESCAPES: Record<string, number> = {
  a: 7,
  b: 8,
  f: 12,
  n: 10,
  r: 13,
  t: 9,
  v: 11,
  '"': 34,
  '\\': 92,
};

/*
 * A path as git's patch headers write it: a path with a control character, a quote or a backslash
 * is wrapped in double quotes with C escapes (\t, \", \\ and \ooo octal bytes); any other is bare.
 * O(n) time and memory.
 */
export const unquoteGitPath = (text: string): string => {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text;
  const bytes: Array<number> = [];
  const body = Buffer.from(text.slice(1, -1), 'utf8');
  for (let at = 0; at < body.length; at += 1) {
    const byte = body[at] ?? 0;
    if (byte !== 0x5c) {
      bytes.push(byte);
      continue;
    }
    const next = String.fromCharCode(body[at + 1] ?? 0);
    const simple = SIMPLE_ESCAPES[next];
    if (simple !== undefined) {
      bytes.push(simple);
      at += 1;
    } else if (/[0-7]/.test(next)) {
      const octal = body.subarray(at + 1, at + 4).toString('latin1');
      bytes.push(Number.parseInt(/^[0-7]{1,3}/.exec(octal)?.[0] ?? '0', 8));
      at += /^[0-7]{1,3}/.exec(octal)?.[0].length ?? 0;
    } else {
      bytes.push(byte);
    }
  }
  return Buffer.from(bytes).toString('utf8');
};

// "a/P b/P" after "diff --git ": the path of a section that has no rename, whose two names are equal.
const sameNamePath = (header: string): string => {
  if (header.startsWith('"')) {
    // quoted: the first quoted name is "a/P"; find where it ends (an unescaped quote)
    let end = 1;
    while (end < header.length && header[end] !== '"') end += header[end] === '\\' ? 2 : 1;
    return unquoteGitPath(header.slice(0, end + 1)).slice(2);
  }
  // bare: "a/P b/P" is 2|P| + 5 characters
  const length = Math.floor((header.length - 5) / 2);
  return header.slice(2, 2 + length);
};

interface Section {
  path: string;
  renamed: boolean;
  added: boolean;
  deleted: boolean;
  binary: boolean;
  additions: number;
  deletions: number;
  ranges: Array<LineRange>;
}

const newSection = (header: string): Section => ({
  path: sameNamePath(header),
  renamed: false,
  added: false,
  deleted: false,
  binary: false,
  additions: 0,
  deletions: 0,
  ranges: [],
});

const statusOfSection = (section: Section): ChangedFileStatus => {
  if (section.added) return 'added';
  if (section.deleted) return 'deleted';
  return section.renamed ? 'renamed' : 'modified';
};

/*
 * The files of a unified diff made with -U0, in the order git printed them. A file's counts are the
 * sums over its hunks (-U0 has no context lines, so a hunk's counts are exactly its changed lines),
 * its ranges the base lines the hunks touch (ranges.ts baseRangeOfHunk), sorted. A renamed file is
 * named by its new path. O(n) time and memory in the patch's size.
 */
export const parsePatch = (patch: string): Array<DiffedFile> => {
  const files: Array<DiffedFile> = [];
  let section: Section | null = null;
  const close = (): void => {
    if (section === null) return;
    files.push({
      path: section.path,
      status: statusOfSection(section),
      additions: section.additions,
      deletions: section.deletions,
      baseRanges: normalizeRanges(section.ranges),
      binary: section.binary,
    });
    section = null;
  };
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      close();
      section = newSection(line.slice('diff --git '.length));
    } else if (section !== null) {
      const hunk = parseHunkHeader(line);
      if (hunk !== null) {
        section.additions += hunk.newCount;
        section.deletions += hunk.oldCount;
        section.ranges.push(baseRangeOfHunk(hunk));
      } else if (line.startsWith('rename to ')) {
        section.renamed = true;
        section.path = unquoteGitPath(line.slice('rename to '.length));
      } else if (line.startsWith('new file mode ')) {
        section.added = true;
      } else if (line.startsWith('deleted file mode ')) {
        section.deleted = true;
      } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
        section.binary = true;
      }
    }
  }
  close();
  return files;
};

// The status letter of a raw record: ":100644 000000 <sha> <sha> D" ends in it.
const rawStatus = (record: string): 'A' | 'D' | null => {
  const letter = record.at(-1);
  return letter === 'A' || letter === 'D' ? letter : null;
};

const NUMSTAT = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/;

/*
 * The added and deleted files of `git diff --raw --numstat -z --diff-filter=AD`: first one raw record
 * per file (":modes shas STATUS", then its NUL-terminated path), then one numstat record per file
 * ("added\tdeleted\tpath", "-\t-" for a binary one). A deleted file's range is its whole base file,
 * [1, lines]; an added one has none. O(n) time and memory.
 */
export const parseAddedDeleted = (output: string): Array<DiffedFile> => {
  const tokens = output.split('\0');
  const status = new Map<string, 'A' | 'D'>();
  let at = 0;
  while (at < tokens.length && (tokens[at] ?? '').startsWith(':')) {
    const letter = rawStatus(tokens[at] ?? '');
    const path = tokens[at + 1] ?? '';
    if (letter !== null) status.set(path, letter);
    at += 2;
  }
  const files: Array<DiffedFile> = [];
  for (; at < tokens.length; at += 1) {
    const counted = NUMSTAT.exec(tokens[at] ?? '');
    if (counted === null) continue;
    const [, added = '', removed = '', path = ''] = counted;
    const letter = status.get(path);
    if (letter === undefined) continue;
    const binary = added === '-';
    const additions = binary ? 0 : Number(added);
    const deletions = binary ? 0 : Number(removed);
    files.push({
      path,
      status: letter === 'A' ? 'added' : 'deleted',
      additions,
      deletions,
      baseRanges: letter === 'D' && deletions > 0 ? [[1, deletions]] : [],
      binary,
    });
  }
  return files;
};
