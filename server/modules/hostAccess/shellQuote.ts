/*
 * ssh hands its command to the remote user's shell as one string, so an argv must be quoted for it:
 * every word in single quotes, a single quote inside a word closed, escaped and reopened. Nothing
 * else is special inside single quotes, so no argument can end up as syntax (`; rm -rf ~`, `$(…)`,
 * a newline). O(n) time and memory.
 */
export const shellQuote = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;

export const quoteArgv = (argv: ReadonlyArray<string>): string => argv.map(shellQuote).join(' ');
