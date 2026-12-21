import { PROMPT_TAGS } from '../../../shared/utils/promptTags';

/*
 * The note the hub puts in front of a message sent with `interrupt` when that message stopped a
 * running turn (dispatch.ts). It tells the agent that its previous step was cut short, so it checks
 * the state before going on: a command killed part-way can leave half-finished changes even though
 * its tool result says the call was rejected, and text it was still writing never reached it.
 *
 * The note is the first text block of the message that starts the next turn; the messages carried
 * over from the stopped turn and the new message follow it as blocks of their own. A transcript
 * shows the user's words without it (transcript.ts, withoutInterruptNote).
 */

// The wording agreed for the line to the target when the interrupt was built
// (git log --grep='interrupt on dispatch').
export const INTERRUPT_NOTE =
  'The hub interrupted your previous step because a new message arrived. A command that was ' +
  'running was killed part-way and may have left partial changes, even if its result says it ' +
  'was rejected; text you were still writing was discarded. Check the state before you continue.';

const OPEN = `<${PROMPT_TAGS.hubNote}>`;
const CLOSE = `</${PROMPT_TAGS.hubNote}>`;

// The note as the agent receives it: one delimited block, so it reads as the hub's and not the user's.
export const INTERRUPT_NOTE_BLOCK = `${OPEN}\n${INTERRUPT_NOTE}\n${CLOSE}`;

/*
 * The text blocks of a user message without the hub's note, and whether one was cut. Only the first
 * block of a message of several blocks can be the note: a message the user typed is always a single
 * block, so nothing they write is ever taken for it, whatever it says.
 */
export const withoutInterruptNote = (
  texts: Array<string>,
): { texts: Array<string>; interrupted: boolean } => {
  const [first, ...rest] = texts;
  const isNote =
    texts.length > 1 && first !== undefined && first.startsWith(OPEN) && first.endsWith(CLOSE);
  return isNote ? { texts: rest, interrupted: true } : { texts, interrupted: false };
};
