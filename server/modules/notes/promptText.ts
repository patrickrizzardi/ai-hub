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
 * (counts.ts), and the tool results (claude/tools/notes.ts).
 */

// Every invisible character: the default-ignorable code points (see DEFAULT_IGNORABLE_CHARACTERS
// below) and the rest of the format characters (Cf: bidirectional marks and overrides, Arabic
// number signs and others). None shows, so a name can use them to hide or reorder text, or to split
// a tag's name so a pattern misses it while a model reads it whole.
const INVISIBLE_CHARACTERS = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;

// The visible characters that read as `<`, `>` and `&` and are not them: fullwidth and small-form
// variants, single angle quotation marks, the angle brackets of CJK and mathematics, and the
// heavy ornamental ones. A model reads `＜/rules＞` as the tag, and the escape below passes it, so
// each is folded to its ASCII look-alike first. Other similar-looking glyphs (a `⟪` or a Cyrillic letter
// inside a tag name) are not folded: the list is the brackets and the ampersand, not every glyph.
const LOOKALIKE_CHARACTERS: Readonly<Record<string, string>> = {
  '\uFF1C': '<', // fullwidth less-than
  '\uFE64': '<', // small less-than
  '\u2039': '<', // single left-pointing angle quotation mark
  '\u2329': '<', // left-pointing angle bracket
  '\u3008': '<', // CJK left angle bracket
  '\u27E8': '<', // mathematical left angle bracket
  '\u276E': '<', // heavy left-pointing angle quotation mark ornament
  '\u29FC': '<', // left-pointing curved angle bracket
  '\uFF1E': '>', // fullwidth greater-than
  '\uFE65': '>', // small greater-than
  '\u203A': '>', // single right-pointing angle quotation mark
  '\u232A': '>', // right-pointing angle bracket
  '\u3009': '>', // CJK right angle bracket
  '\u27E9': '>', // mathematical right angle bracket
  '\u276F': '>', // heavy right-pointing angle quotation mark ornament
  '\u29FD': '>', // right-pointing curved angle bracket
  '\uFF06': '&', // fullwidth ampersand
  '\uFE60': '&', // small ampersand
};
const LOOKALIKE_PATTERN = new RegExp(`[${Object.keys(LOOKALIKE_CHARACTERS).join('')}]`, 'g');

// Text with its invisible characters removed. O(n) time and memory in the text.
export const stripInvisible = (text: string): string => text.replaceAll(INVISIBLE_CHARACTERS, '');

/*
 * The one escape for a short text (a name, title, reason, reading condition) that goes into a
 * prompt or a tool answer: invisible characters are removed, look-alike brackets and ampersands are
 * folded to the real ones, and then `&`, `<` and `>` are escaped, so no such text can write, close
 * or hide one of the hub's tags. O(n) time and memory in the text. The invisible characters go
 * first and the `&` escape goes before `<` and `>`, so a character that is removed cannot rebuild
 * a tag and the entities the escape adds are not escaped again.
 */
export const escapePromptText = (text: string): string =>
  stripInvisible(text)
    .replaceAll(LOOKALIKE_PATTERN, (character) => LOOKALIKE_CHARACTERS[character] ?? character)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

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
// `<notes >` and `<NOTES>` are). A model reads `-` and `_` alike, so either stands for both
// (`<hub_message>`, `<shared-notes>`). Tag names hold only letters, `-` and `_`, so they need no
// other regex escaping. The spaces after the slash sit inside its optional group, so no run of
// spaces can be split between two `\s*` (that split backtracked quadratically: a 60k body of `<`
// and spaces took seconds); each `<` is tried in time linear in the spaces after it.
const PROMPT_TAG_NAME_PATTERN = PROMPT_TAG_NAMES.map((name) => name.replaceAll(/[-_]/g, '[-_]'));
const PROMPT_TAG_PATTERN = new RegExp(
  `<(\\s*(?:\\\\?/\\s*)?(?:${PROMPT_TAG_NAME_PATTERN.join('|')}))(?![\\w-])`,
  'gi',
);

// Unicode default-ignorable code points (the Default_Ignorable_Code_Point property: all format
// characters Cf, plus variation selectors, the combining grapheme joiner, Hangul fillers and other
// invisible characters outside Cf). They render as nothing, so a model reads `</no\u200Btes>` or
// `</no\u034Ftes>` as the real tag, and a pattern that allowed them at every spot inside a tag
// would have to be written around each letter. They are removed from the text before the tags are
// looked for.
const DEFAULT_IGNORABLE_CHARACTERS = /\p{Default_Ignorable_Code_Point}/gu;

/*
 * A note body as it is sent, with the hub's prompt tags made inert. Default-ignorable characters are
 * removed first, so none can hide a tag from the pattern; this changes only the sent text, never
 * the stored note. Cost: an emoji ZWJ or variation-selector sequence, or a soft hyphen, reaches
 * the model as its separate characters. Every other byte is left as written, so code
 * (`Array<string>`, `a < b && c > d`, `<div>`) reads unchanged. Each hub tag's `<` becomes `&lt;`,
 * which the model reads as the same text, but which can no longer close the block the body sits in
 * or open one of the hub's own.
 * Visible lookalikes (fullwidth `＜`) are not matched. O(n) time and memory in the body.
 */
export const neutralizePromptTags = (body: string): string =>
  body.replaceAll(DEFAULT_IGNORABLE_CHARACTERS, '').replaceAll(PROMPT_TAG_PATTERN, '&lt;$1');

// A note in full as it is sent: the title as a heading, fully escaped, then the body with only the
// hub's tags neutralised. renderNoteFull of the escaped title and neutralised body.
export const renderPromptNoteFull = (note: { title: string; body: string }): string =>
  renderNoteFull({ title: escapePromptText(note.title), body: neutralizePromptTags(note.body) });
