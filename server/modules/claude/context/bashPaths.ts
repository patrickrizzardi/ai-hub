const WORD_SEPARATORS = /[\s;|&<>()=]+/;
const QUOTE_EDGES = /^['"`]+|['"`]+$/g;

export const wordsOfBashCommand = (command: string): Array<string> =>
  command
    .split(WORD_SEPARATORS)
    .map((word) => word.replace(QUOTE_EDGES, ''))
    .filter((word) => word !== '' && !word.startsWith('-'));
