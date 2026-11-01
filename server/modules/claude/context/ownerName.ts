/*
 * The owner's name as the owner block of the line context (lineContext.ts) writes it into an
 * agent's system prompt: the only place a user's name enters a prompt, so it is handled as
 * untrusted text. Every run of control characters (newlines included) and other whitespace becomes
 * one space, so a name cannot start a line of its own (a fake heading or instruction), and invisible
 * format characters are dropped so a name cannot hide or reorder text; the result
 * is trimmed and cut to OWNER_NAME_MAX characters. null when nothing is left, or when the name is
 * the seeded placeholder 'Owner', which names nobody: the block then speaks of "the owner".
 */

export const OWNER_NAME_MAX = 80;

const PLACEHOLDER = 'Owner';

// Invisible format characters (zero-width space and joiners, bidirectional marks and overrides,
// soft hyphen, tag characters) are dropped outright: they show nothing and only hide or reorder text
const INVISIBLE = /\p{Cf}+/gu;

// C0 and C1 control characters, and any whitespace (which in JS includes the Unicode line and
// paragraph separators)
const UNSAFE_RUN = /[\p{Cc}\s]+/gu;

export const promptSafeOwnerName = (name: string): string | null => {
  const cleaned = [...name.replace(INVISIBLE, '').replace(UNSAFE_RUN, ' ').trim()]
    .slice(0, OWNER_NAME_MAX)
    .join('')
    .trimEnd();
  return cleaned === '' || cleaned === PLACEHOLDER ? null : cleaned;
};
