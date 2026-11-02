/*
 * What changed inside a line: the words of a removed line and the line that replaced it, each
 * marked changed or kept, for the diff and the changed-fields table to brighten. A pure function,
 * so the view only wraps segments.
 */

/** A run of a line's text, changed or kept. */
export interface Segment {
  readonly text: string;
  readonly changed: boolean;
}

/** Both sides of a pair, split the same way. */
export interface WordDiff {
  readonly before: ReadonlyArray<Segment>;
  readonly after: ReadonlyArray<Segment>;
}

/**
 * The token table is (tokens before + 1) × (tokens after + 1) cells. Past this many (about 300
 * tokens a side, a line of some 900 characters) the pair gets no inline marks: the line is still
 * shown removed and added, only not word by word, and no line builds a table the size of a page.
 */
export const MAX_WORD_CELLS = 100_000;

// A word (letters, digits, underscore, in any script), a run of whitespace, or a run of anything
// else (punctuation): `qa` stays one token, and a changed word is never split into letters.
const TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]+/gu;

const tokensOf = (line: string): Array<string> => line.match(TOKEN) ?? [];

const isSpace = (token: string): boolean => token.trim() === '';

/** For each token of `a`, whether the longest common subsequence with `b` keeps it, and of `b`. */
const kept = (
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
  same: (x: string, y: string) => boolean,
): { a: Array<boolean>; b: Array<boolean> } => {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  // table[i * width + j]: the longest common subsequence of a[i..] and b[j..]
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] = same(a[i] ?? '', b[j] ?? '')
        ? (table[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const keepA = Array.from({ length: n }, () => false);
  const keepB = Array.from({ length: m }, () => false);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (same(a[i] ?? '', b[j] ?? '')) {
      keepA[i] = true;
      keepB[j] = true;
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return { a: keepA, b: keepB };
};

// Whether the nearest word on that side of a whitespace token is changed.
const nearestWordChanged = (
  tokens: ReadonlyArray<string>,
  keep: ReadonlyArray<boolean>,
  from: number,
  step: -1 | 1,
): boolean => {
  for (let index = from + step; index >= 0 && index < tokens.length; index += step) {
    if (!isSpace(tokens[index] ?? '')) {
      return !(keep[index] ?? false);
    }
  }
  return false;
};

/*
 * Joins neighbouring tokens of one kind into segments. Whitespace between two changed words counts
 * as changed, so "was here" reads as one bright run, not two.
 */
const segmentsOf = (
  tokens: ReadonlyArray<string>,
  keep: ReadonlyArray<boolean>,
): Array<Segment> => {
  const marks = tokens.map((token, index) => {
    if (!isSpace(token)) {
      return !(keep[index] ?? false);
    }
    const before = nearestWordChanged(tokens, keep, index, -1);
    const after = nearestWordChanged(tokens, keep, index, 1);
    return before && after;
  });
  const out: Array<Segment> = [];
  tokens.forEach((token, index) => {
    const changed = marks[index] ?? false;
    const last = out.at(-1);
    if (last !== undefined && last.changed === changed) {
      out[out.length - 1] = { text: last.text + token, changed };
    } else {
      out.push({ text: token, changed });
    }
  });
  return out;
};

// A word: letters, digits or underscore. Punctuation and whitespace are kept and marked, but do not
// count toward whether a pair is an edit, so "repo's" weighs as one word plus its "s", not three.
const WORD = /^[\p{L}\p{N}_]+$/u;

const isWord = (token: string): boolean => WORD.test(token);

const wordCount = (tokens: ReadonlyArray<string>): number => tokens.filter(isWord).length;

/**
 * The words that changed between a removed line and the line that replaced it, or null when the
 * pair gets no inline marks: identical lines, an empty side, a pair past MAX_WORD_CELLS, or a pair
 * that is not an edit of one line into the other. A pair is an edit when, ignoring case, at least
 * half the words (not punctuation) of its longer side are shared; a pair of lines that differ only
 * in punctuation is an edit too, since all their words are shared; then the marks come from an exact comparison, so a
 * case change (`qa` to `QA`) marks the word. A replaced line that shares less is shown removed and
 * added with no marks, so the view never brightens noise.
 */
export const wordDiff = (before: string, after: string): WordDiff | null => {
  if (before === after || before.trim() === '' || after.trim() === '') {
    return null;
  }
  const a = tokensOf(before);
  const b = tokensOf(after);
  if ((a.length + 1) * (b.length + 1) > MAX_WORD_CELLS) {
    return null;
  }
  const folded = kept(a, b, (x, y) => !isSpace(x) && x.toLowerCase() === y.toLowerCase());
  const shared = a.filter((token, index) => isWord(token) && (folded.a[index] ?? false)).length;
  if (shared * 2 < Math.max(wordCount(a), wordCount(b))) {
    return null;
  }
  const exact = kept(a, b, (x, y) => !isSpace(x) && x === y);
  return { before: segmentsOf(a, exact.a), after: segmentsOf(b, exact.b) };
};
