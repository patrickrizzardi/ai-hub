import { expect, test } from 'bun:test';
import { quoteArgv } from './shellQuote';

/*
 * High tier (untrusted input reaches a remote shell). Bug caught: an argument that ends its quote
 * and becomes syntax (`'; touch x; '`), expands (`$(…)`, backticks, `$HOME`), splits (spaces), or
 * is lost (empty, newline), when the remote shell parses the line ssh sends. Each word goes through
 * a real `sh` and must come back unchanged.
 */
test.each<[string, Array<string>]>([
  ['plain words', ['echo', 'hello']],
  ['spaces', ['a b', '  c  ']],
  ['a single quote', ["it's", "'", "''"]],
  ['a closing quote and a command', ["'; touch /tmp/hub-quote-injected; '"]],
  ['expansions', ['$(id)', '`id`', '$HOME', '${HOME}', '~', '*', '?']],
  ['separators', [';', '&&', '|', '>', '<', '&', '\\', '#', '!']],
  ['newlines and an empty word', ['a\nb', '', '\t']],
  ['double quotes', ['"x"', '"$HOME"']],
])('%s survive the shell as the words they are', async (_name, words) => {
  const child = Bun.spawn(
    ['sh', '-c', `for word in ${quoteArgv(words)}; do printf '%s\\0' "$word"; done`],
    {
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const out = await new Response(child.stdout).text();
  await child.exited;
  expect(out.split('\0').slice(0, -1)).toEqual(words);
});
