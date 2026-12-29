import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';

import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

import { assertNever } from '@/lib/assertNever';

import { setHeight } from './imageLayout';
import type { Entry, Part } from './transcript';
import type { ToolCall } from './tools';
import type { TurnSummary } from './turns';
import { segmentsOf, summaryOf } from './turns';

/*
 * The chat as the stream draws it: one flat list of rows. A turn of the agent can hold hundreds of
 * parts, so the stream windows over rows (a message of yours, a turn's header, one part of a turn),
 * never over whole turns, and a turn is only as heavy as the parts of it in view.
 */

/** Space above a row: none for the first, a turn's gap for the first row of an entry, a part's gap inside one. */
export type Lead = 'first' | 'entry' | 'part';

export type UserEntry = Extract<Entry, { kind: 'user' }>;

export type Row =
  | {
      readonly kind: 'user';
      readonly key: string;
      readonly lead: Lead;
      readonly ownerTurn: boolean;
      readonly entry: UserEntry;
    }
  /** The agent's name over its turn; the narrow pane has none. */
  | {
      readonly kind: 'head';
      readonly key: string;
      readonly lead: Lead;
      readonly ownerTurn: boolean;
    }
  | {
      readonly kind: 'part';
      readonly key: string;
      readonly lead: Lead;
      readonly ownerTurn: boolean;
      readonly part: Part;
    }
  | {
      readonly kind: 'turn';
      readonly key: string;
      readonly lead: Lead;
      readonly ownerTurn: false;
      readonly turn: TurnSummary;
      readonly open: boolean;
    };

const staysOpenInFoldedTurn = (part: Part): boolean =>
  part.kind === 'final' ||
  part.kind === 'interim' ||
  part.kind === 'question' ||
  part.kind === 'walkthrough';

export interface FlattenOptions {
  readonly compact: boolean;
  readonly openTurns: ReadonlySet<string>;
  readonly active: boolean;
}

/** The rows of the entries, top to bottom. The narrow pane (`compact`) draws a turn as its parts only. */
export const flattenEntries = (
  entries: ReadonlyArray<Entry>,
  { compact, openTurns, active }: FlattenOptions,
): ReadonlyArray<Row> => {
  const rows: Array<Row> = [];
  const lead = (first: boolean): Lead => {
    if (rows.length === 0) {
      return 'first';
    }
    return first ? 'entry' : 'part';
  };
  const pushEntries = (group: ReadonlyArray<Entry>, ownerTurn: boolean): void => {
    for (const entry of group) {
      if (entry.kind === 'user') {
        rows.push({ kind: 'user', key: entry.key, lead: lead(true), ownerTurn, entry });
        continue;
      }
      if (!compact) {
        rows.push({ kind: 'head', key: `${entry.key}/head`, lead: lead(true), ownerTurn });
      }
      entry.parts.forEach((part, position) => {
        rows.push({
          kind: 'part',
          key: part.key,
          lead: lead(compact && position === 0),
          ownerTurn,
          part,
        });
      });
    }
  };
  if (compact) {
    pushEntries(entries, true);
    return rows;
  }
  const segments = segmentsOf(entries);
  segments.forEach((segment, position) => {
    if (segment.kind === 'owner') {
      pushEntries(segment.entries, true);
      return;
    }
    const [starter] = segment.entries;
    const key = `${starter?.key ?? `segment-${position}`}/turn`;
    const open = openTurns.has(key);
    const running = active && position === segments.length - 1;
    rows.push({
      kind: 'turn',
      key,
      lead: lead(true),
      ownerTurn: false,
      turn: summaryOf(segment, running),
      open,
    });
    if (open) {
      pushEntries(segment.entries, false);
      return;
    }
    for (const entry of segment.entries) {
      if (entry.kind !== 'agent') {
        continue;
      }
      const parts = entry.parts.filter(staysOpenInFoldedTurn);
      if (parts.length > 0) {
        pushEntries([{ ...entry, parts }], false);
      }
    }
  });
  return rows;
};

export const countsAsNew = (row: Row): boolean =>
  row.kind === 'turn' ||
  (row.kind === 'user' && row.ownerTurn) ||
  (row.kind === 'part' &&
    (row.part.kind === 'question' ||
      (row.part.kind === 'walkthrough' && row.part.display.as === 'card')));

const sameCall = (a: ToolCall, b: ToolCall): boolean => {
  if (a === b) {
    return true;
  }
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.label !== b.label ||
    a.startedAt !== b.startedAt ||
    a.over !== b.over ||
    a.typing !== b.typing
  ) {
    return false;
  }
  if (a.result === null || b.result === null) {
    return a.result === b.result;
  }
  return (
    a.result.ok === b.result.ok &&
    a.result.durationMs === b.result.durationMs &&
    a.result.childSessionId === b.result.childSessionId &&
    a.result.output === b.result.output
  );
};

const sameCallOrNone = (a: ToolCall | undefined, b: ToolCall | undefined): boolean =>
  a === undefined || b === undefined ? a === b : sameCall(a, b);

type Narration = Exclude<
  Part,
  { kind: 'final' | 'tool' | 'dispatch' | 'images' | 'files' | 'question' | 'walkthrough' }
>;

/** The same images, in the same order: an image never changes once stored. */
const sameImages = (a: ReadonlyArray<SessionImage>, b: ReadonlyArray<SessionImage>): boolean =>
  a.length === b.length && a.every((image, position) => image.id === b[position]?.id);

/** The same files, in the same order: a file never changes once stored. */
const sameFiles = (a: ReadonlyArray<SessionFile>, b: ReadonlyArray<SessionFile>): boolean =>
  a.length === b.length && a.every((file, position) => file.id === b[position]?.id);

/** Rows of words: the same kind, saying the same thing. */
const sameWords = (a: Narration, b: Part): boolean => {
  switch (a.kind) {
    case 'interim':
      return b.kind === 'interim' && a.text === b.text && a.id === b.id;
    case 'placeholder':
      return b.kind === 'placeholder' && a.text === b.text && a.id === b.id;
    case 'cut':
      return b.kind === 'cut' && a.text === b.text && a.cut === b.cut;
    case 'thinking':
      return b.kind === 'thinking' && a.text === b.text && a.seconds === b.seconds;
    case 'notice':
      return b.kind === 'notice' && a.tone === b.tone && a.text === b.text;
    default:
      return assertNever(a);
  }
};

/** The same question in the same state: only its state, answer and close time ever change. */
const sameQuestion = (a: Extract<Part, { kind: 'question' }>, b: Part): boolean =>
  b.kind === 'question' &&
  a.question.id === b.question.id &&
  a.question.state === b.question.state &&
  a.question.closedAt === b.question.closedAt &&
  JSON.stringify(a.question.answer) === JSON.stringify(b.question.answer);

const sameWalkthrough = (a: Extract<Part, { kind: 'walkthrough' }>, b: Part): boolean =>
  b.kind === 'walkthrough' &&
  a.key === b.key &&
  JSON.stringify(a.display) === JSON.stringify(b.display) &&
  JSON.stringify(a.view) === JSON.stringify(b.view);

const sameAnswer = (a: Extract<Part, { kind: 'final' }>, b: Part): boolean =>
  b.kind === 'final' &&
  a.text === b.text &&
  a.id === b.id &&
  a.stats?.durationMs === b.stats?.durationMs &&
  a.stats?.tokens === b.stats?.tokens;

const samePart = (a: Part, b: Part): boolean => {
  if (a === b) {
    return true;
  }
  switch (a.kind) {
    case 'final':
      return sameAnswer(a, b);
    case 'tool':
      return b.kind === 'tool' && sameCall(a.call, b.call);
    case 'dispatch':
      return b.kind === 'dispatch' && a.childId === b.childId && sameCallOrNone(a.call, b.call);
    case 'images':
      return b.kind === 'images' && sameImages(a.images, b.images);
    case 'files':
      return b.kind === 'files' && sameFiles(a.files, b.files);
    case 'question':
      return sameQuestion(a, b);
    case 'walkthrough':
      return sameWalkthrough(a, b);
    case 'interim':
    case 'placeholder':
    case 'cut':
    case 'thinking':
    case 'notice':
      return sameWords(a, b);
    default:
      return assertNever(a);
  }
};

const sameReactionNote = (a: UserEntry['reaction'], b: UserEntry['reaction']): boolean =>
  a?.reactionId === b?.reactionId && a?.removal === b?.removal && a?.label === b?.label;

const sameUser = (a: UserEntry, b: UserEntry): boolean =>
  a.text === b.text &&
  a.id === b.id &&
  sameReactionNote(a.reaction, b.reaction) &&
  sameImages(a.images, b.images) &&
  sameFiles(a.files, b.files) &&
  a.who === b.who &&
  a.whoTip === b.whoTip &&
  a.undelivered === b.undelivered &&
  a.midTurn === b.midTurn &&
  a.sentAt === b.sentAt;

/**
 * Two rows with the same key draw the same thing. The assembly rebuilds every part on each live
 * delta, so rows are told apart by what they hold and never by object identity: a row whose
 * content is unchanged is skipped when the chat re-renders.
 */
export const sameRow = (a: Row, b: Row): boolean => {
  if (a === b) {
    return true;
  }
  if (a.key !== b.key || a.kind !== b.kind || a.lead !== b.lead || a.ownerTurn !== b.ownerTurn) {
    return false;
  }
  if (a.kind === 'turn' && b.kind === 'turn') {
    return a.open === b.open && JSON.stringify(a.turn) === JSON.stringify(b.turn);
  }
  if (a.kind === 'user' && b.kind === 'user') {
    return sameUser(a.entry, b.entry);
  }
  if (a.kind === 'part' && b.kind === 'part') {
    return samePart(a.part, b.part);
  }
  return true;
};

/** Lines a text takes at about `width` characters a line. */
const linesOf = (text: string, width: number): number =>
  text.split('\n').reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / width)), 0);

/** Pixels above a row, as the stream spaces it. */
export const gapAbove = (lead: Lead, compact: boolean): number => {
  if (lead === 'first') {
    return 0;
  }
  if (compact) {
    return 2;
  }
  return lead === 'entry' ? 14 : 6;
};

/** What one of your messages takes: its images, its file rows and its words. */
const estimateUser = (entry: Extract<Entry, { kind: 'user' }>, compact: boolean): number => {
  const images = entry.images.length === 0 || compact ? 0 : setHeight(entry.images) + 10;
  // a file row is 50 px and 4 px apart, with the bubble's 10 px gap above the list
  const { length: fileCount } = entry.files;
  const files = fileCount === 0 || compact ? 0 : 54 * fileCount - 4 + 10;
  return compact ? 28 : 60 + images + files + 22 * linesOf(entry.text, 70);
};

const sharedFileHeights: Readonly<Record<SessionFile['kind'], number>> = {
  pdf: 140,
  video: 262,
  text: 50,
  docx: 50,
  xlsx: 50,
  pptx: 50,
  archive: 50,
};

const sharedFileGap = 6;

const sharedFooter = 28;

/** What the agent's shared images (the set and its caption) or files (a row, a PDF card or a player) take, each with the footer under it. */
const estimateShared = (part: Extract<Part, { kind: 'images' | 'files' }>): number =>
  part.kind === 'images'
    ? setHeight(part.images) + 22 + sharedFooter * part.images.length
    : part.files.reduce((total, file) => total + sharedFileHeights[file.kind] + sharedFooter, 0) +
      sharedFileGap * (part.files.length - 1);

const estimateQuestion = (question: SessionQuestionView): number =>
  question.state === 'open' ? 110 + 46 * (question.options.length + 1) : 72;

/**
 * What a row is likely to take before it has been drawn and measured: close enough that the
 * scrollbar and the blocks standing in for rows are about right, and replaced by the measured
 * height the first time the row is drawn.
 */
export const estimateRow = (row: Row, compact: boolean): number => {
  const gap = gapAbove(row.lead, compact);
  if (row.kind === 'head') {
    return gap + 16;
  }
  if (row.kind === 'user') {
    return gap + estimateUser(row.entry, compact);
  }
  if (row.kind === 'turn') {
    return gap + 32;
  }
  const { part } = row;
  switch (part.kind) {
    case 'interim':
      return gap + (compact ? 28 : 22 * linesOf(part.text, 100));
    case 'final':
      return gap + (compact ? 28 : 96 + 24 * linesOf(part.text, 100));
    case 'cut':
    case 'placeholder':
      return gap + 24;
    case 'notice':
      return gap + 40;
    case 'dispatch':
      return gap + (compact ? 76 : 32);
    case 'tool':
      return gap + 28;
    case 'thinking':
      return gap + 48;
    case 'images':
    case 'files':
      return gap + estimateShared(part);
    case 'question':
      return gap + estimateQuestion(part.question);
    case 'walkthrough':
      return gap + (part.display.as === 'card' ? 420 : 40);
    default:
      return assertNever(part);
  }
};
