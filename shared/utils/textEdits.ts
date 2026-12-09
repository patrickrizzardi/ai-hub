import type { TextEdit } from '../validation/TextEdit';

/*
 * Exact-text edits of one text, the plumbing behind artifact_update `edits` and update_note
 * `edits`. A pure transform: what the result must satisfy, and the wording of a refusal, belong to
 * the caller.
 */

// Counts occurrences, overlapping ones included, so "aa" in "aaa" is 2 and counts as ambiguous.
// O(n * m) time worst case, O(1) memory.
const countOccurrences = (text: string, needle: string): number => {
  let count = 0;
  let from = text.indexOf(needle);
  while (from !== -1) {
    count += 1;
    from = text.indexOf(needle, from + 1);
  }
  return count;
};

// The first edit that cannot apply: its position in the list (from 0) and how many times its
// oldText occurs in the text it was matched against. `matches` is 0, or more than 1 without replaceAll.
export interface TextEditRefusal {
  index: number;
  matches: number;
}

export type TextEditsResult = { ok: true; value: string } | { ok: false; refusal: TextEditRefusal };

/*
 * Applies the edits in order, each to the result of the one before, and answers the new text, or
 * the first refusal. An edit with replaceAll false needs its oldText exactly once; with replaceAll
 * true, at least once, and every non-overlapping occurrence (left to right) is replaced. oldText is
 * matched literally.
 * O(edits * (text + replacement) * oldText) time worst case, O(text) memory.
 */
export const applyTextEdits = (text: string, edits: ReadonlyArray<TextEdit>): TextEditsResult => {
  let current = text;
  for (const [index, edit] of edits.entries()) {
    const matches = countOccurrences(current, edit.oldText);
    if (matches === 0 || (matches > 1 && !edit.replaceAll)) {
      return { ok: false, refusal: { index, matches } };
    }
    current = current.split(edit.oldText).join(edit.newText);
  }
  return { ok: true, value: current };
};

/*
 * The sentence every tool that applies edits uses for a refusal: how many times oldText matched,
 * and what to do about it. `where` names the text searched, with its leading space (" in the body").
 */
export const textEditRefusalText = ({ matches }: TextEditRefusal, where = ''): string =>
  matches === 0
    ? `oldText matched 0 times${where} (it is matched exactly, character for character, after the edits before it)`
    : `oldText matched ${matches} times, not once; add surrounding text to make it unique, or set replaceAll`;
