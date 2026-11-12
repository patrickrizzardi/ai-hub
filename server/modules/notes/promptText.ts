import { renderNoteFull, renderNoteHeader } from '../../../shared/utils/noteText';
import { PROMPT_TAG_NAMES } from '../claude/promptTags';

/*
 * Note text as it enters a prompt or a message to an agent. A note's title and reading condition
 * are the owner's or another agent's words, so a `</shared_notes>` in one would close the hub's
 * tag and let the rest pose as a section of the prompt (`<always-rules>...`). Escaping `&`, `<` and
 * `>` makes the text inert while it stays readable. A note's body is markdown that often holds
 * code, so it is not escaped whole: only the hub's own tags are neutralised (neutralizePromptTags).
 * Every path that sends note text goes through here: the always-on sections
 * (claude/context/noteIndex.ts), the mid-session note (claude/context/libraryNote.ts), the
 * relevance block (claude/context/relevanceNotes.ts) and the counts that measure what is sent
 * (counts.ts).
 */

// O(n) time and memory in the text. `&` goes first so the entities it adds are not escaped again.
export const escapePromptText = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// The line a note's header is sent as, and is measured on (headerTokens): renderNoteHeader of the
// escaped title and reading condition.
export const renderPromptNoteHeader = (note: { title: string; readWhen: string }): string =>
  renderNoteHeader({
    title: escapePromptText(note.title),
    readWhen: escapePromptText(note.readWhen),
  });

// An opening or closing tag of the hub's (claude/promptTags.ts, the list every builder takes its
// tag from): `<`, optional spaces, an optional `/` (or the JSON-escaped `\/`), optional spaces, the
// name, and then anything but more name (so `<notes-app>` and `<rulesets>` are not matched,
// `<notes >` and `<NOTES>` are). "Spaces" are whitespace and Unicode format characters (`\p{Cf}`:
// zero-width space, joiners, soft hyphen, BOM), which render as nothing, so a model may read
// `<\u200B/notes>` as the real tag; fullwidth lookalikes (`＜`) are not matched. A model reads `-`
// and `_` alike, so either stands for both (`<hub_message>`, `<shared-notes>`). Tag names hold only letters, `-` and `_`, so they need no
// other regex escaping. The spaces after the slash sit inside its optional group, so no run of
// spaces can be split between two quantified runs (that split backtracked quadratically: a 60k
// body of `<` and spaces took seconds); one combined class keeps it so, and each `<` is tried in
// time linear in the spaces after it.
const PROMPT_TAG_NAME_PATTERN = PROMPT_TAG_NAMES.map((name) => name.replaceAll(/[-_]/g, '[-_]'));
const TAG_GAP = '[\\s\\p{Cf}]';
const PROMPT_TAG_PATTERN = new RegExp(
  `<(${TAG_GAP}*(?:\\\\?/${TAG_GAP}*)?(?:${PROMPT_TAG_NAME_PATTERN.join('|')}))(?![\\w-])`,
  'giu',
);

/*
 * A note body with the hub's prompt tags made inert and every other byte left as written, so code
 * (`Array<string>`, `a < b && c > d`, `<div>`) reads unchanged. Each hub tag's `<` becomes `&lt;`,
 * which the model reads as the same text, but which can no longer close the block the body sits in
 * or open one of the hub's own. O(n) time and memory in the body.
 */
export const neutralizePromptTags = (body: string): string =>
  body.replaceAll(PROMPT_TAG_PATTERN, '&lt;$1');

// A note in full as it is sent: the title as a heading, fully escaped, then the body with only the
// hub's tags neutralised. renderNoteFull of the escaped title and neutralised body.
export const renderPromptNoteFull = (note: { title: string; body: string }): string =>
  renderNoteFull({ title: escapePromptText(note.title), body: neutralizePromptTags(note.body) });
