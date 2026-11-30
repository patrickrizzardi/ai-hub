import { escapePromptText, stripInvisible } from '../../notes/promptText';

/*
 * The owner's name as the owner block of the line context (lineContext.ts) writes it into an
 * agent's system prompt: the only place a user's name enters a prompt, so it is handled as
 * untrusted text. Every run of control characters (newlines included) and other whitespace becomes
 * one space, so a name cannot start a line of its own (a fake heading or instruction); the result
 * is trimmed and cut to OWNER_NAME_MAX characters. Invisible characters are dropped first and the
 * kept name goes through escapePromptText last (notes/promptText.ts, the one escape for short
 * prompt text), so a name cannot hide or reorder text, nor write or close one of the hub's tags
 * (`</always-rules>`, or the same in fullwidth `＜／always-rules＞`); the cut counts the name's own
 * characters, never the escape's. null when nothing is left, or when the name is the seeded
 * placeholder 'Owner', which names nobody: the block then speaks of "the owner".
 */

export const OWNER_NAME_MAX = 80;

const PLACEHOLDER = 'Owner';

// C0 and C1 control characters, and any whitespace (which in JS includes the Unicode line and
// paragraph separators)
const UNSAFE_RUN = /[\p{Cc}\s]+/gu;

export const promptSafeOwnerName = (name: string): string | null => {
  const cleaned = [...stripInvisible(name).replace(UNSAFE_RUN, ' ').trim()]
    .slice(0, OWNER_NAME_MAX)
    .join('')
    .trimEnd();
  return cleaned === '' || cleaned === PLACEHOLDER ? null : escapePromptText(cleaned);
};
