/*
 * How an artifact's frames read as versions (docs/mockups/artifact-tabs.html): the words every label
 * shares, shown once; a leading "A:" shown as a letter; and the one scale the Side by side columns
 * share.
 */

/** The narrowest a Side by side column gets; past what fits, the row scrolls sideways. */
export const COLUMN_MIN_WIDTH = 320;

export interface SplitLabels {
  /** The words every label starts with, up to and including " —"; '' when there is none. */
  readonly lead: string;
  /** Each label without that lead, in the order given. */
  readonly names: ReadonlyArray<string>;
}

/**
 * The shared prefix of the labels up to " — ", cut from each, so "Pause all — A: x" and "Pause all —
 * B: y" read "A: x" and "B: y" under one "Pause all —". Fewer than two labels, or labels that do
 * not all start with the first one's prefix, are left whole. O(n * m) time for n labels of length m.
 */
export const splitLabels = (labels: ReadonlyArray<string>): SplitLabels => {
  const [first] = labels;
  if (first === undefined || labels.length < 2) {
    return { lead: '', names: labels };
  }
  const dash = first.indexOf(' — ');
  if (dash < 0) {
    return { lead: '', names: labels };
  }
  const prefix = first.slice(0, dash + 3);
  if (!labels.every((label) => label.startsWith(prefix))) {
    return { lead: '', names: labels };
  }
  return { lead: prefix.trim(), names: labels.map((label) => label.slice(prefix.length)) };
};

const LETTER_LABEL = /^([A-Z]):\s*(.*)$/;

/** A label that starts with a capital letter and a colon: the letter apart from the rest. */
export const letterOf = (
  name: string,
): { readonly letter: string | null; readonly text: string } => {
  const match = LETTER_LABEL.exec(name);
  return match === null
    ? { letter: null, text: name }
    : { letter: match[1] ?? null, text: match[2] ?? '' };
};

/**
 * Screen px per page px when a page `pageWidth` px wide is drawn into a column `columnWidth` px
 * wide. A column or a page with no width has no scale: null, so the caller draws nothing yet.
 */
export const fitScale = (columnWidth: number, pageWidth: number): number | null =>
  columnWidth > 0 && pageWidth > 0 ? columnWidth / pageWidth : null;
