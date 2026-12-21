import type { NoteAttributes } from '../../../../shared/validation/Note';
import { renderPromptNoteHeader } from '../../notes/promptText';
import { wrapPart } from '../platformPrompt';
import { PROMPT_TAGS } from '../../../../shared/utils/promptTags';
import type { ContextPiece } from './piece';

/*
 * The always-on notes sections: for the agent's ALWAYS notes in its audience (notes/audience.ts),
 * a fixed introduction, then one line per note, its title and when to read it and never its body,
 * ordered by title. A note shared with no one (share 'none') goes in a `notes` section, a note
 * shared by role or with every agent in a `shared_notes` section, each wrapped by wrapPart
 * (platformPrompt.ts). A section with no note is left out entirely, so an agent with no notes gets
 * a prompt byte-identical to one built before notes existed. composeContext puts them last.
 *
 * Each line is renderPromptNoteHeader(note) (the title and reading condition escaped, so a note cannot
 * close the tag or forge a section), the text the count worker measures a note's `headerTokens`
 * on (notes/counts.ts), so a stored count is the count of the line sent. `tokens` is the sum of
 * those stored counts, which is what the always-on budget sums too (notes/budget.ts). It leaves
 * out the introduction, the line breaks and the tag's wrapper, which are fixed hub text with no
 * stored count, accounted as in runbookIndex.ts.
 *
 * The introduction stands on its own: it assumes nothing about the owner's rules or runbooks.
 */

// Bump whenever an introduction, the line layout or a tag changes, so a stored part names its text.
const VERSION = 1;

const PRIVATE_TAG = PROMPT_TAGS.notes;
const SHARED_TAG = PROMPT_TAGS.sharedNotes;

const PRIVATE_INTRODUCTION =
  'These are notes you wrote down to know again later, each given by its title and when to read ' +
  'it. Only the titles and reading conditions are in this session; the text of a note is not ' +
  'available to you here.';

const SHARED_INTRODUCTION =
  'These are notes shared with you, written by you or by other agents, each given by its title ' +
  'and when to read it. Only the titles and reading conditions are in this session; the text of ' +
  'a note is not available to you here.';

type IndexedNote = Pick<
  NoteAttributes,
  'id' | 'title' | 'readWhen' | 'share' | 'headerTokens' | 'trigger'
>;

// The order notes are sent in, here and in the library note (libraryNote.ts): by title in plain
// string order, not localeCompare, because what is sent must not depend on the locale; the id
// settles equal titles.
export const compareNotes = (
  a: Pick<IndexedNote, 'id' | 'title'>,
  b: Pick<IndexedNote, 'id' | 'title'>,
): number => {
  if (a.title === b.title) return a.id - b.id;
  return a.title < b.title ? -1 : 1;
};

interface Section {
  shared: boolean;
  label: string;
  tag: string;
  introduction: string;
}

// O(n log n) time, O(n) memory in the notes: sorts a copy.
const section = (
  notes: Array<IndexedNote>,
  { shared, label, tag, introduction }: Section,
): ContextPiece | null => {
  if (notes.length === 0) return null;
  const byTitle = [...notes].sort(compareNotes);
  const counts = byTitle.map((note) => note.headerTokens);
  return {
    part: {
      source: 'notes',
      version: VERSION,
      shared,
      noteIds: byTitle.map((note) => note.id),
      text: wrapPart(tag, [introduction, '', ...byTitle.map(renderPromptNoteHeader)].join('\n')),
    },
    label,
    tokens: counts.includes(null) ? null : counts.reduce<number>((sum, n) => sum + (n ?? 0), 0),
    entries: byTitle.map(({ id, title, headerTokens }) => ({
      id,
      name: title,
      tokens: headerTokens,
    })),
    fixedText: introduction,
    tag,
    joins: byTitle.length,
  };
};

// The sections for the given notes, private first, each only when it has a note. Only ALWAYS notes
// are sent up front: a note of another trigger is left out here, whatever the caller passed.
export const noteIndex = (notes: Array<IndexedNote>): Array<ContextPiece> => {
  const always = notes.filter((note) => note.trigger === 'ALWAYS');
  return [
    section(
      always.filter((note) => note.share === 'none'),
      { shared: false, label: 'Notes', tag: PRIVATE_TAG, introduction: PRIVATE_INTRODUCTION },
    ),
    section(
      always.filter((note) => note.share !== 'none'),
      { shared: true, label: 'Shared notes', tag: SHARED_TAG, introduction: SHARED_INTRODUCTION },
    ),
  ].filter((piece) => piece !== null);
};
