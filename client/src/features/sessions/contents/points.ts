import type { Row } from '../logic/rows';
import { isFromOwner } from '../logic/transcript';

/*
 * The session's table of contents: where a reader can jump to. Your own messages, and the h1 and h2
 * headings an agent already wrote in its replies (a final answer or narration). Nothing is asked of
 * the agent: the points are read out of the text the chat already holds.
 */

export type PointKind = 'you' | 'h1' | 'h2';

export interface ContentsPoint {
  /** Unique within the session; stable while the point's row keeps its place. */
  readonly key: string;
  /** The chat row to scroll to. */
  readonly rowKey: string;
  /** Where that row sits in the chat, top to bottom. */
  readonly rowIndex: number;
  readonly kind: PointKind;
  /** One line: your message's first words, or the heading's text. */
  readonly text: string;
  /** Which of the row's headings this is, from 0; always 0 for your message. */
  readonly ordinal: number;
  /** How many of your messages come at or before this point; 0 before the first. */
  readonly turn: number;
  /** When the message that opened this point's turn was sent, in ms; null before the first, or when the chat does not know. */
  readonly turnAt: number | null;
}

interface Heading {
  readonly level: 1 | 2;
  readonly text: string;
}

/** A line's text is cut here, so one very long message cannot make a long entry. */
const maxTextLength = 200;

const fenceOpen = /^ {0,3}(`{3,}|~{3,})/;
const atxHeading = /^ {0,3}(#{1,2})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;

/** A heading's words without its inline markup: links keep their text, code and emphasis lose their marks. */
const plainText = (markdown: string): string =>
  markdown
    .replaceAll(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/__(.+?)__/g, '$1')
    .replaceAll(/[`*]/g, '')
    .trim();

/**
 * The `#` and `##` headings of a markdown text, top to bottom. A heading inside a fenced code block
 * is code, and an indented, quoted or listed one is not a heading of the page, so none of them count.
 * Setext headings (a line underlined by `===`) are not read.
 *
 * O(n) time in the text's length, O(h) memory in the headings found.
 */
export const headingsOf = (text: string): ReadonlyArray<Heading> => {
  const found: Array<Heading> = [];
  let fence: { readonly mark: string; readonly length: number } | null = null;
  for (const line of text.split('\n')) {
    if (fence !== null) {
      const close = new RegExp(`^ {0,3}${fence.mark}{${fence.length},}[ \\t]*$`);
      if (close.test(line)) {
        fence = null;
      }
      continue;
    }
    const opened = fenceOpen.exec(line);
    if (opened !== null) {
      const run = opened[1] ?? '```';
      fence = { mark: run.startsWith('`') ? '`' : '~', length: run.length };
      continue;
    }
    const heading = atxHeading.exec(line);
    const words = plainText(heading?.[2] ?? '');
    if (heading !== null && words !== '') {
      found.push({ level: heading[1]?.length === 1 ? 1 : 2, text: words.slice(0, maxTextLength) });
    }
  }
  return found;
};

/** What a message of yours reads as in the list: its words on one line, or what it carries when it has none. */
const lineOf = (text: string, hasImages: boolean): string => {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  if (line === '') {
    return hasImages ? '(images)' : '(empty message)';
  }
  return line.slice(0, maxTextLength);
};

/** Headings found per row, kept while a row's text is unchanged, so a live delta rereads only what changed. */
export type HeadingCache = Map<
  string,
  { readonly text: string; readonly headings: ReadonlyArray<Heading> }
>;

const cachedHeadings = (
  cache: HeadingCache,
  rowKey: string,
  text: string,
): ReadonlyArray<Heading> => {
  const held = cache.get(rowKey);
  if (held?.text === text) {
    return held.headings;
  }
  const headings = headingsOf(text);
  cache.set(rowKey, { text, headings });
  return headings;
};

/**
 * The table of contents of a chat's rows, top to bottom. `cache` is the caller's, so it lives as
 * long as the chat does.
 *
 * O(rows + changed text) time with a warm cache, O(points) memory.
 */
export const contentsPoints = (
  rows: ReadonlyArray<Row>,
  cache: HeadingCache,
): ReadonlyArray<ContentsPoint> => {
  const points: Array<ContentsPoint> = [];
  let turn = 0;
  let turnAt: number | null = null;
  rows.forEach((row, rowIndex) => {
    if (row.kind === 'user' && isFromOwner(row.entry) && row.entry.reaction === undefined) {
      turn += 1;
      turnAt = row.entry.sentAt ?? null;
      points.push({
        key: row.key,
        rowKey: row.key,
        rowIndex,
        kind: 'you',
        text: lineOf(row.entry.text, row.entry.images.length > 0),
        ordinal: 0,
        turn,
        turnAt,
      });
      return;
    }
    if (row.kind === 'part' && (row.part.kind === 'final' || row.part.kind === 'interim')) {
      cachedHeadings(cache, row.key, row.part.text).forEach((heading, ordinal) => {
        points.push({
          key: `${row.key}#${ordinal}`,
          rowKey: row.key,
          rowIndex,
          kind: heading.level === 1 ? 'h1' : 'h2',
          text: heading.text,
          ordinal,
          turn,
          turnAt,
        });
      });
    }
  });
  return points;
};

/** The same points, each saying the same thing in the same place: nothing for a reader to redraw. */
export const samePoints = (
  a: ReadonlyArray<ContentsPoint>,
  b: ReadonlyArray<ContentsPoint>,
): boolean =>
  a.length === b.length &&
  a.every((point, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      point.key === other.key &&
      point.kind === other.kind &&
      point.text === other.text &&
      point.rowIndex === other.rowIndex &&
      point.turn === other.turn &&
      point.turnAt === other.turnAt
    );
  });

/** The fewest points worth a table of contents; a shorter session shows none. */
export const minPoints = 3;
