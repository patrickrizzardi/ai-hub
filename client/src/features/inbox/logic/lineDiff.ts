import type { Segment, WordDiff } from './wordDiff';
import { wordDiff } from './wordDiff';

/*
 * The text diff of a change: the lines two texts share, and the lines that left and arrived, with
 * the words that changed inside a removed line and the line that replaced it (wordDiff.ts). Pure
 * functions, so the view only lays rows out.
 */

export type LineOpType = 'same' | 'del' | 'add';

export interface LineOp {
  readonly type: LineOpType;
  readonly text: string;
  /** The line's number in the old text, 1-based; null for an added line. */
  readonly oldNo: number | null;
  /** The line's number in the new text, 1-based; null for a removed line. */
  readonly newNo: number | null;
}

interface RawOp {
  readonly type: LineOpType;
  readonly text: string;
}

/** An empty text has no lines; any other text has one more line than it has line breaks. */
const linesOf = (text: string): Array<string> => (text === '' ? [] : text.split('\n'));

/**
 * The longest-common-subsequence table is (old lines + 1) × (new lines + 1) cells. Past this many
 * the lines between the shared head and tail are shown as removed, then added: still a correct
 * diff, only not the smallest, and the page never builds a table the size of the text squared.
 */
export const MAX_TABLE_CELLS = 4_000_000;

const del = (text: string): RawOp => ({ type: 'del', text });
const add = (text: string): RawOp => ({ type: 'add', text });

/** The ops that turn `a` into `b`, by the longest common subsequence of their lines. */
const middleOps = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): Array<RawOp> => {
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > MAX_TABLE_CELLS) {
    return [...a.map(del), ...b.map(add)];
  }
  const width = m + 1;
  // table[i * width + j]: the longest common subsequence of a[i..] and b[j..]
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const ops: Array<RawOp> = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    const left = a[i];
    const right = b[j];
    if (left !== undefined && left === right) {
      ops.push({ type: 'same', text: left });
      i += 1;
      j += 1;
    } else if (
      left !== undefined &&
      (right === undefined || (table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0))
    ) {
      ops.push(del(left));
      i += 1;
    } else if (right !== undefined) {
      ops.push(add(right));
      j += 1;
    }
  }
  return ops;
};

/**
 * The line diff of `before` against `after`, in text order. Lines shared at the start and the end
 * are matched directly, so only the changed middle costs anything; a removed line comes before the
 * line that replaced it.
 */
export const diffLines = (before: string, after: string): Array<LineOp> => {
  const a = linesOf(before);
  const b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) {
    head += 1;
  }
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  const same = (lines: ReadonlyArray<string>): Array<RawOp> =>
    lines.map((text) => ({ type: 'same', text }));
  const raw = [
    ...same(a.slice(0, head)),
    ...middleOps(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
    ...same(a.slice(a.length - tail)),
  ];
  let oldNo = 0;
  let newNo = 0;
  return raw.map(({ type, text }) => {
    oldNo += type === 'add' ? 0 : 1;
    newNo += type === 'del' ? 0 : 1;
    return {
      type,
      text,
      oldNo: type === 'add' ? null : oldNo,
      newNo: type === 'del' ? null : newNo,
    };
  });
};

/** How many lines the diff adds and removes. */
export const countChanges = (ops: ReadonlyArray<LineOp>): { added: number; removed: number } => ({
  added: ops.filter((op) => op.type === 'add').length,
  removed: ops.filter((op) => op.type === 'del').length,
});

/**
 * A row of the side by side layout: a shared line, or a run of changes paired up left to right.
 * `words` marks what changed inside the pair, null when it gets no inline marks.
 */
export interface SideRow {
  readonly change: 'same' | 'changed';
  readonly old: LineOp | null;
  readonly next: LineOp | null;
  readonly words: WordDiff | null;
}

/** Splits the ops into shared lines and the runs of changes between them. */
const blocks = (
  ops: ReadonlyArray<LineOp>,
): Array<LineOp | { removed: Array<LineOp>; added: Array<LineOp> }> => {
  const out: Array<LineOp | { removed: Array<LineOp>; added: Array<LineOp> }> = [];
  let run: { removed: Array<LineOp>; added: Array<LineOp> } | null = null;
  for (const op of ops) {
    if (op.type === 'same') {
      run = null;
      out.push(op);
    } else {
      if (run === null) {
        run = { removed: [], added: [] };
        out.push(run);
      }
      (op.type === 'del' ? run.removed : run.added).push(op);
    }
  }
  return out;
};

/** The words that changed between the run's removed and added line at one index, if both exist. */
const pairWords = (
  run: { removed: Array<LineOp>; added: Array<LineOp> },
  index: number,
): WordDiff | null => {
  const old = run.removed[index];
  const next = run.added[index];
  return old === undefined || next === undefined ? null : wordDiff(old.text, next.text);
};

/**
 * The side by side rows: each run of changes puts its removed lines on the left and its added
 * lines on the right, paired in order, with the shorter side left empty at the end.
 */
export const sideRows = (ops: ReadonlyArray<LineOp>): Array<SideRow> =>
  blocks(ops).flatMap((block): Array<SideRow> => {
    if ('type' in block) {
      return [{ change: 'same', old: block, next: block, words: null }];
    }
    const length = Math.max(block.removed.length, block.added.length);
    return Array.from({ length }, (_, index) => ({
      change: 'changed',
      old: block.removed[index] ?? null,
      next: block.added[index] ?? null,
      words: pairWords(block, index),
    }));
  });

/** A row of the inline layout: a line, with what changed inside it when it is one of a pair. */
export type InlineRow = LineOp & { readonly words: ReadonlyArray<Segment> | null };

/**
 * The inline rows: each run of changes lists its removed lines, then its added lines. The removed
 * and added line at the same index of a run are a pair, as side by side pairs them, and carry the
 * same word marks.
 */
export const inlineRows = (ops: ReadonlyArray<LineOp>): Array<InlineRow> =>
  blocks(ops).flatMap((block): Array<InlineRow> => {
    if ('type' in block) {
      return [{ ...block, words: null }];
    }
    const pairs = block.removed.map((_, index) => pairWords(block, index));
    return [
      ...block.removed.map((op, index) => ({ ...op, words: pairs[index]?.before ?? null })),
      ...block.added.map((op, index) => ({ ...op, words: pairs[index]?.after ?? null })),
    ];
  });
