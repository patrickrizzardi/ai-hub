import { expect, test } from 'bun:test';

import { neutraliseTerminalText } from './terminal';

// Bug: a remote server retitles or rewrites the user's terminal through the log. Tier: High (untrusted input).
test.each<[string, string, string]>([
  ['an OSC title ended by BEL', 'before\u001b]0;pwned\u0007after', 'beforeafter'],
  ['an OSC title ended by ST', 'a\u001b]2;title\u001b\\b', 'ab'],
  ['an OSC hyperlink', 'x\u001b]8;;http://evil.example\u0007link\u001b]8;;\u0007y', 'xlinky'],
  ['an unterminated OSC to the end', 'keep\u001b]0;never ends', 'keep'],
  ['CSI colours', '\u001b[1;31mred\u001b[0m', 'red'],
  ['CSI cursor moves and erase', 'a\u001b[2K\u001b[1Ab', 'ab'],
  ['a DCS string', 'p\u001bPq#0;2;0;0;0\u001b\\q', 'pq'],
  ['a charset select', 'a\u001b(0b', 'ab'],
  ['a two-character escape', 'a\u001bcb', 'ab'],
  ['8-bit CSI', 'a\u009b31mb', 'ab'],
  ['8-bit OSC', 'a\u009d0;t\u0007b', 'ab'],
  ['a lone ESC at the end', 'a\u001b', 'a'],
])('removes %s', (_name, input, expected) => {
  expect(neutraliseTerminalText(input)).toBe(expected);
});

// Bug: a carriage return rewrites a line on screen, hiding what the command printed. Tier: High (untrusted input).
test.each<[string, string]>([
  ['downloading 10%\rdownloading 100%', 'downloading 10%\ndownloading 100%'],
  ['one\r\ntwo', 'one\ntwo'],
])('turns carriage returns into line breaks: %p', (input, expected) => {
  expect(neutraliseTerminalText(input)).toBe(expected);
});

// Bug: a stray control character is acted on, or silently hidden so the log hides what was sent. Tier: High (untrusted input).
test('shows other control characters as pictures and drops C1 and bidi overrides', () => {
  expect(neutraliseTerminalText('a\u0000b\u0007c\u007fd')).toBe('a␀b␇c␡d');
  expect(neutraliseTerminalText('a\u0085b‮c')).toBe('abc');
});

// Bug: tabs and line breaks, which du, ls and ps output relies on, are damaged. Tier: High (untrusted input).
test('keeps tab, newline and ordinary text, accents and emoji untouched', () => {
  const text = '38G\t/var/lib/docker\nnaïve ✓ 日本 🚀\n';
  expect(neutraliseTerminalText(text)).toBe(text);
});
