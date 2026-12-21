import type { NoteDraft } from './draft';
import { emptyDraft, sameDraft } from './draft';

/*
 * A save refused with a 409 means the note changed after the owner opened it. Three copies are
 * compared, field by field: `base` (the note as opened), `yours` (the draft) and `theirs` (the note
 * the hub holds now). Only a field both sides changed, to different values, needs a choice; the rest
 * merge on their own. Yours is always the default pick (plan #14), so nothing typed is lost unless
 * the owner chooses to drop it.
 */

export type ConflictField =
  'title' | 'readWhen' | 'body' | 'trigger' | 'sharing' | 'where' | 'expires';

export type Side = 'yours' | 'theirs';

/** The draft keys each field of the conflict stands for; sharing is the share and its roles together. */
const keysOf: Record<ConflictField, ReadonlyArray<keyof NoteDraft>> = {
  title: ['title'],
  readWhen: ['readWhenText'],
  body: ['body'],
  trigger: ['trigger'],
  sharing: ['share', 'roleIds'],
  where: ['projectIds'],
  expires: ['expiresOn'],
};

/** The order the form shows fields in. */
export const conflictFields: ReadonlyArray<ConflictField> = [
  'title',
  'readWhen',
  'body',
  'sharing',
  'where',
  'expires',
  'trigger',
];

export const conflictLabels: Record<ConflictField, string> = {
  title: 'Title',
  readWhen: 'Read when',
  body: 'Body',
  trigger: 'Trigger',
  sharing: 'Shared with',
  where: 'Where',
  expires: 'Expires',
};

const pickKeys = (draft: NoteDraft, field: ConflictField): NoteDraft => {
  const keys = keysOf[field];
  const picked: Partial<Record<keyof NoteDraft, unknown>> = {};
  for (const key of keys) {
    picked[key] = draft[key];
  }
  return picked as NoteDraft;
};

/** Whether two drafts agree on one field: the other fields are blanked so only this one is compared. */
const sameField = (a: NoteDraft, b: NoteDraft, field: ConflictField): boolean => {
  const blank = (draft: NoteDraft): NoteDraft => ({
    ...emptyDraft(),
    ...pickKeys(draft, field),
  });
  return sameDraft(blank(a), blank(b));
};

export interface ConflictReading {
  /** Fields both sides changed, to different values: each needs the owner's pick. */
  readonly clashing: ReadonlyArray<ConflictField>;
  /** Fields only the other side changed (or both changed to the same value): taken as they are now. */
  readonly theirsOnly: ReadonlyArray<ConflictField>;
  /** Fields only the owner changed: kept. */
  readonly yoursOnly: ReadonlyArray<ConflictField>;
}

/** Sorts every field by who changed it. O(fields × size of the text) time. */
export const readConflict = (
  base: NoteDraft,
  yours: NoteDraft,
  theirs: NoteDraft,
): ConflictReading => {
  const clashing: Array<ConflictField> = [];
  const theirsOnly: Array<ConflictField> = [];
  const yoursOnly: Array<ConflictField> = [];
  for (const field of conflictFields) {
    const youChanged = !sameField(base, yours, field);
    const theyChanged = !sameField(base, theirs, field);
    if (youChanged && theyChanged && !sameField(yours, theirs, field)) {
      clashing.push(field);
    } else if (theyChanged) {
      theirsOnly.push(field);
    } else if (youChanged) {
      yoursOnly.push(field);
    }
  }
  return { clashing, theirsOnly, yoursOnly };
};

/**
 * The draft that results from the owner's picks. A clashing field takes the side picked (Yours when
 * none is), a field only they changed takes theirs, and every other field stays the owner's.
 */
export const resolveConflict = (
  base: NoteDraft,
  yours: NoteDraft,
  theirs: NoteDraft,
  picks: Partial<Record<ConflictField, Side>>,
): NoteDraft => {
  const { clashing, theirsOnly } = readConflict(base, yours, theirs);
  const takeFromTheirs = new Set<ConflictField>(theirsOnly);
  for (const field of clashing) {
    if (picks[field] === 'theirs') {
      takeFromTheirs.add(field);
    }
  }
  let merged: NoteDraft = yours;
  for (const field of takeFromTheirs) {
    merged = { ...merged, ...pickKeys(theirs, field) };
  }
  return merged;
};

export interface Mark {
  readonly text: string;
  /** True for words that are not in the other text. */
  readonly changed: boolean;
}

/** The product of two word counts above which a text is shown unmarked rather than compared. */
const MARK_LIMIT = 4_000_000;

const wordsOf = (text: string): Array<string> => text.split(/\s+/).filter((word) => word !== '');

/** Which of `words` sit in the longest run of words they share with `other`, in order. */
const sharedWords = (words: ReadonlyArray<string>, other: ReadonlyArray<string>): Set<number> => {
  const width = other.length + 1;
  const table = new Uint32Array((words.length + 1) * width);
  for (let i = words.length - 1; i >= 0; i -= 1) {
    for (let j = other.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        words[i] === other[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const shared = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < words.length && j < other.length) {
    if (words[i] === other[j]) {
      shared.add(i);
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return shared;
};

/**
 * `text` as runs, its words absent from `other` marked changed (the longest common run of words
 * decides which are absent); the space between two changed words is part of the change, so a
 * changed phrase reads as one mark. O(words × otherWords) time and memory; past MARK_LIMIT the text
 * is returned unmarked instead of freezing the form on a very long body.
 */
export const markChanges = (text: string, other: string): Array<Mark> => {
  const words = wordsOf(text);
  const otherWords = wordsOf(other);
  if (words.length * otherWords.length > MARK_LIMIT) {
    return [{ text, changed: false }];
  }
  const shared = sharedWords(words, otherWords);
  const tokens = text.split(/(\s+)/).filter((token) => token !== '');
  const wordChanged: Array<boolean> = [];
  let wordIndex = 0;
  for (const token of tokens) {
    wordChanged.push(/^\s+$/.test(token) ? false : !shared.has(wordIndex++));
  }
  const marks: Array<Mark> = [];
  tokens.forEach((token, at) => {
    const isSpace = /^\s+$/.test(token);
    const changed = isSpace
      ? wordChanged[at - 1] === true && wordChanged[at + 1] === true
      : wordChanged[at] === true;
    const last = marks.at(-1);
    if (last?.changed === changed) {
      marks[marks.length - 1] = { text: last.text + token, changed };
    } else {
      marks.push({ text: token, changed });
    }
  });
  return marks;
};

/** `draft` with one conflict field replaced by the same field of `source`: what picking a side does. */
export const withField = (
  draft: NoteDraft,
  source: NoteDraft,
  field: ConflictField,
): NoteDraft => ({
  ...draft,
  ...pickKeys(source, field),
});
