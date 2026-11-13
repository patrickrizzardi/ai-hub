/*
 * Remote output is untrusted: a server can put terminal control sequences in a command's output
 * (an OSC `ESC ] 0 ; title BEL` that retitles a terminal, CSI cursor moves and colours, strings
 * that hide or rewrite lines). The log is HTML, where they would show as stray characters, and the
 * text a user copies out of it would carry them into a terminal pasted into. The hub stores the
 * scrubbed output as the server sent it, so the screen neutralises it here, before rendering and
 * before Copy.
 */

const ESC = '\u001b';
const BEL = '\u0007';
const STRING_TERMINATOR = '\u009c';

// every sequence a terminal would act on, as one alternation so the text is scanned once:
//   ESC ] … (OSC), ESC P/X/^/_ … (DCS, SOS, PM, APC): a string up to BEL or ST, or to the end of
//     the text when unterminated (a terminal swallows what follows such a string too)
//   ESC [ … (CSI): parameters, intermediates, a final byte
//   ESC and one more character (charset selects, ESC c, ESC 7 …), including ESC followed by an
//     intermediate and a final byte
//   the 8-bit forms of CSI (U+009B), OSC (U+009D) and the other string introducers (U+0090,
//     U+0098, U+009E, U+009F), which a UTF-8 decoder hands over as single characters
const sequence = new RegExp(
  [
    `${ESC}[\\]PX^_][\\s\\S]*?(?:${BEL}|${ESC}\\\\|${STRING_TERMINATOR}|$)`,
    `${ESC}\\[[0-?]*[ -/]*[@-~]?`,
    `${ESC}[ -/]*[0-~]?`,
    `\u009b[0-?]*[ -/]*[@-~]?`,
    `[\u009d\u0090\u0098\u009e\u009f][\\s\\S]*?(?:${BEL}|${STRING_TERMINATOR}|$)`,
  ].join('|'),
  'gu',
);

// what is left after the sequences: other C0 controls (not tab and newline), DEL, the remaining
// C1 controls, and the bidirectional overrides that reorder text on screen
// oxlint-disable-next-line no-control-regex -- matching control characters is the point
const strayControl = /[\u0000-\u0008\u000b-\u001f\u007f\u0080-\u009f‪-‮⁦-⁩]/gu;

/** A control character as its visible "control picture" (U+2400 block), so it is seen, not acted on. */
const visible = (character: string): string => {
  const code = character.codePointAt(0) ?? 0;
  if (code <= 0x1f) {
    return String.fromCodePoint(0x2400 + code);
  }
  return code === 0x7f ? '␡' : '';
};

/**
 * Text safe to render and copy: terminal control sequences removed whole (their payload goes with
 * them), carriage returns turned into line breaks so a "\r" cannot overwrite a line on screen, and
 * every other control character shown as its control picture (␀ … ␡), or dropped when it is a
 * C1 control or a bidirectional override. Tab and newline stay. O(n) time, O(n) memory: one scan
 * for the sequences, one for strays, on a copy.
 */
export const neutraliseTerminalText = (text: string): string =>
  text.replace(sequence, '').replace(/\r\n?/gu, '\n').replace(strayControl, visible);
