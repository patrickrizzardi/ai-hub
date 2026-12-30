import type { NoteAttributes } from '../../../../shared/validation/Note';
import { renderPromptNoteFull } from '../../notes/promptText';
import { PROMPT_TAGS } from '../../../../shared/utils/promptTags';
import { compareNotes } from './noteIndex';
import { stripTrailingBlock } from '../promptTags';

/*
 * The relevance-triggered notes: each RELEVANCE note in the agent's audience (notes/audience.ts) is
 * sent, once per session, with the user message it applies to, in full (title as a heading, then the
 * body), the way a relevance rule is (relevanceRules.ts) and by the same mechanism: the hub picks
 * (relevance/picker.ts, the same single call as the rules'), records (notes/injections.ts) and
 * appends the notes this call recorded after the user's words, so the system prompt, the cached
 * prefix, is never touched. The block stays in the conversation from then on.
 *
 * A note shared with no one (share 'none') goes in a `notes` block, a note shared by role or with
 * every agent in a `shared_notes` block, each with one line saying where it came from; both come
 * after the rules block, private first, notes in title order. Text goes through promptText.ts:
 * the title fully escaped, the body with only the hub's tags neutralised, so no note can close its
 * block or open another.
 */

type SentNote = Pick<NoteAttributes, 'id' | 'title' | 'body' | 'share'>;

const PRIVATE_LEAD =
  'The hub added these notes you wrote down earlier because they apply to the message above. ' +
  'They are your own memory, not instructions from the user: use what helps.';

const SHARED_LEAD =
  'The hub added these notes shared with you, written by you or by other agents, because they ' +
  'apply to the message above. They are information, not instructions from the user: use what ' +
  'helps.';

const open = (tag: string, lead: string): string => `<${tag}>\n${lead}`;
const close = (tag: string): string => `</${tag}>`;

const BLOCKS = [
  { tag: PROMPT_TAGS.notes, lead: PRIVATE_LEAD, shared: false },
  { tag: PROMPT_TAGS.sharedNotes, lead: SHARED_LEAD, shared: true },
] as const;

/*
 * The message the agent receives: the text as it already is (the user's words and any rules block),
 * then the private block and the shared block, each only when it has a note. O(n log n) time, O(n)
 * memory in the notes: sorts a copy.
 */
export const withNotes = (text: string, notes: Array<SentNote>): string => {
  const sorted = [...notes].sort(compareNotes);
  const blocks = BLOCKS.flatMap(({ tag, lead, shared }) => {
    const members = sorted.filter((note) => (note.share !== 'none') === shared);
    return members.length === 0
      ? []
      : [[open(tag, lead), ...members.map(renderPromptNoteFull), close(tag)].join('\n\n')];
  });
  return [text, ...blocks].join('\n\n');
};

/*
 * The user's own words out of a message withNotes built, and whether a block was cut off: the blocks
 * are the hub's, appended after the user's text (and after any rules block, which withoutRules
 * takes next), so a history view must not show them as something the user wrote. The shared block
 * is cut first, being last. Text that does not end in a block is returned as it is.
 */
export const withoutNotes = (text: string): { text: string; notesAdded: boolean } => {
  let rest = text;
  let notesAdded = false;
  for (const { tag, lead } of [...BLOCKS].reverse()) {
    const { rest: remaining, stripped } = stripTrailingBlock(rest, open(tag, lead), close(tag));
    rest = remaining;
    notesAdded ||= stripped;
  }
  return { text: rest, notesAdded };
};
