import { renderNoteHeader } from '../../../shared/utils/noteText';

/*
 * Note text as it enters a prompt or a message to an agent. A note's title and reading condition
 * are the owner's or another agent's words, so a `</shared_notes>` in one would close the hub's
 * tag and let the rest pose as a section of the prompt (`<always-rules>...`). Escaping `&`, `<` and
 * `>` makes the text inert while it stays readable. Every path that sends note text goes through
 * here: the always-on sections (claude/context/noteIndex.ts), the mid-session note
 * (claude/context/libraryNote.ts) and the counts that measure what is sent (counts.ts).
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
