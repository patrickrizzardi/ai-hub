import type { Emoji } from './emojiData';
import { allEmoji } from './emojiData';

const wordsOf = (text: string): ReadonlyArray<string> =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');

export const searchEmoji = (query: string): ReadonlyArray<Emoji> => {
  const wanted = wordsOf(query);
  if (wanted.length === 0) {
    return [];
  }
  return allEmoji.filter((item) => {
    const held = wordsOf(`${item.name} ${item.words}`);
    return wanted.every((word) => held.some((candidate) => candidate.startsWith(word)));
  });
};

const RECENT_LIMIT = 8;

export const withRecent = (recent: ReadonlyArray<string>, char: string): ReadonlyArray<string> =>
  [char, ...recent.filter((held) => held !== char)].slice(0, RECENT_LIMIT);

export const recentEmoji = (recent: ReadonlyArray<string>): ReadonlyArray<Emoji> =>
  recent.flatMap((char) => allEmoji.find((item) => item.char === char) ?? []);
